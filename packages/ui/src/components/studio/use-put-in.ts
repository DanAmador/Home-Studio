import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { CompositionDetail, Recording, RecordingSpan } from "@homestudio/contract/api";
import { type Timeline, timelineOf, voiceTrack } from "@homestudio/contract/hand-edits";
import { api, explain } from "@/lib/api";
import { folderFor, isRecordingFile } from "@/lib/library";
import { type LiveValue, liveValue, type SettableValue } from "@/lib/live-value";
import { BROUGHT_IN, INSIDE, inMainRow, type Plan, planAdd, soundsOnly, type Where } from "./bring-in";
import type { Pick } from "./selection";
import { useStable } from "./tracks";
import { drawOn, type EditByHand } from "./use-hand-edits";

/** Something on its way onto the timeline, drawn where it will be. */
export interface Incoming {
  key: string;
  name: string;
  where: Where;
  /** How long it is, in seconds; null when that isn't known: a line while it's held, a short block while it comes in. */
  seconds: number | null;
  /** A file from the computer let go: how much of it is here, 0 to 1, and how many of its drop come before it. */
  coming?: { sent: number; nth: number };
  /** It can't be let go here. */
  refused?: boolean;
}

/** A recording as it goes in: all of it, or the `span` marked while it was looked at (838). */
export type Taken = Recording & { span?: RecordingSpan };

/** The recording open over the picture, and what has to be done before it goes in. */
export interface Looked {
  recording: Recording;
  ready?: () => Promise<boolean>;
}

/** Recordings from Media and files from the computer put on the timeline, each time as one change. */
export interface PutIn {
  /** Open over the picture (recording-preview.tsx); putting anything in closes it. */
  looking: SettableValue<Looked | null>;
  /** What is held over the timeline, or let go and not answered yet. */
  held: SettableValue<readonly Incoming[]>;
  /** The files let go that are still being brought in. */
  coming: LiveValue<readonly Incoming[]>;
  /** The composition as it is, whatever trial of it is drawn, and a number that moves with it. */
  now: () => { timeline: Timeline; version: number };
  /** The composition with the room they make. */
  around: (plan: Plan) => CompositionDetail;
  /** Puts them in, after `ready` when there is something to do first; what is `held` stays drawn until the answer. */
  put: (recordings: readonly Taken[], where: Where, ready?: () => Promise<boolean>) => void;
  /** Like a paste. */
  atPlayhead: (recordings: readonly Taken[], ready?: () => Promise<boolean>) => void;
  /** Brings them into the library, then puts them in where they were let go. */
  files: (files: readonly File[], where: Where) => void;
}

const NONE: readonly Incoming[] = [];

/** Files brought into a library folder, one after the other: what came, in their order, and a sentence for each that didn't. `onSent` hears how far each is. */
export async function bringFiles(files: readonly File[], folder: string, onSent?: (nth: number, sent: number) => void): Promise<{ came: Recording[]; problems: string[] }> {
  const came: Recording[] = [];
  const problems: string[] = [];
  for (const [i, f] of files.entries()) {
    try {
      came.push(await api.uploadRecording(folder, f, (sent) => onSent?.(i, sent)));
    } catch (error) {
      problems.push(`${f.name} didn't come in: ${explain(error).detail}`);
    }
  }
  return { came, problems };
}

export function usePutIn({
  name,
  detail,
  edit,
  pickAll,
  refuse,
  locked,
  playhead,
  inside,
}: {
  name: string;
  detail: CompositionDetail | undefined;
  edit: EditByHand;
  pickAll: (picks: Pick[]) => void;
  refuse: (why: string) => void;
  locked: (() => void) | null;
  /** Seconds. */
  playhead: LiveValue<number>;
  /** Gone into a scene: only sound alone goes in from there, in a sound row. */
  inside: boolean;
}): PutIn {
  const queryClient = useQueryClient();
  const [held, coming] = useMemo(() => [liveValue(NONE), liveValue(NONE)] as const, []);
  const looking = useMemo(() => liveValue<Looked | null>(null), []);
  const latest = useRef(detail);
  latest.current = detail;
  const read = useRef<{ detail: CompositionDetail; timeline: Timeline; version: number } | null>(null);
  const now = useStable(() => {
    if (read.current?.detail !== latest.current) read.current = { detail: latest.current!, timeline: timelineOf(latest.current!), version: (read.current?.version ?? 0) + 1 };
    return read.current!;
  });
  const around = useStable((plan: Plan) => drawOn(latest.current!, plan.around));
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => void (here.current = false);
  }, []);

  // What was let go is on the timeline once the answer is: its stand-in goes as it is drawn.
  const answering = useRef<readonly Incoming[] | null>(null);
  const settle = useCallback(() => {
    // Something else may be held by now.
    if (answering.current && held.get() === answering.current) held.set(NONE);
    answering.current = null;
  }, [held]);
  useLayoutEffect(settle, [detail?.shotsInOrder, detail?.above, detail?.audio, settle]);

  // An add is drawn with the engine's answer, so the next one waits for it: it goes beside what the first put in.
  const last = useRef<Promise<CompositionDetail | null> | null>(null);
  const send = (recordings: readonly Taken[], where: (t: Timeline) => Where, ready?: () => Promise<boolean>, problems: readonly string[] = []) => {
    const mine = (last.current ?? Promise.resolve(null)).then(async (answer) => {
      if (ready && !(await ready())) return null;
      const on = answer ?? latest.current;
      if (!on) return null;
      const t = timelineOf(on);
      const plan = planAdd(t, recordings, where(t));
      if (plan === BROUGHT_IN) return locked?.(), null;
      const d = typeof plan === "string" ? null : await edit(plan.edit);
      const why = [...problems, ...(typeof plan === "string" ? [plan] : plan.left ? [plan.left] : [])].join(" ");
      if (here.current && d && typeof plan !== "string") pickAll(plan.picks);
      if (here.current && why && (d || typeof plan === "string")) refuse(why);
      return d;
    });
    last.current = mine;
    return mine.finally(() => {
      if (last.current === mine) last.current = null;
    });
  };

  const put = useStable((recordings: readonly Taken[], where: Where, ready?: () => Promise<boolean>) => {
    looking.set(null);
    const shown = held.get();
    answering.current = shown;
    void send(recordings, () => where, ready).finally(() => held.get() === shown && settle());
  });
  const atPlayhead = useStable((recordings: readonly Taken[], ready?: () => Promise<boolean>) => {
    // Refused, what is being looked at stays open with its mark.
    if (inside && !soundsOnly(recordings)) return refuse(INSIDE);
    looking.set(null);
    const at = playhead.get();
    void send(recordings, (t) => inMainRow(t, at), ready);
  });

  const files = useStable(async (all: readonly File[], where: Where) => {
    const media = all.filter((f) => isRecordingFile(f.name));
    const problems = all.length > media.length ? [`${all.length - media.length === 1 ? all.find((f) => !media.includes(f))!.name : `${all.length - media.length} files`} isn't footage, sound or a picture the library takes.`.replace("files isn't", "files aren't")] : [];
    if (!media.length) return problems[0] ? refuse(problems[0]) : undefined;
    if (locked && "row" in where && !media.every(soundFile)) return locked();
    // Sound alone goes in a sound row wherever it was let go.
    const shown: Where = "row" in where && media.every(soundFile) ? { track: voiceTrack(now().timeline.tracks), at: where.at } : where;
    const batch = crypto.randomUUID();
    const mine = media.map((f, nth): Incoming => ({ key: `${batch}:${nth}`, name: f.name, where: shown, seconds: null, coming: { sent: 0, nth } }));
    coming.set([...coming.get(), ...mine]);
    const answer = await bringFiles(media, folderFor(name, null), (nth, sent) => coming.set(coming.get().map((c) => (c.key === mine[nth]!.key ? { ...c, coming: { sent, nth } } : c))));
    void queryClient.invalidateQueries({ queryKey: ["library"] });
    problems.push(...answer.problems);
    try {
      if (answer.came.length) await send(answer.came, () => where, undefined, problems);
      else if (here.current) refuse(problems.join(" "));
    } finally {
      coming.set(coming.get().filter((c) => !mine.some((m) => m.key === c.key)));
    }
  });
  return useMemo(() => ({ looking, held, coming, now, around, put, atPlayhead, files: (f, w) => void files(f, w) }), [looking, held, coming, now, around, put, atPlayhead, files]);
}

/** Sound by its type, or its name when the system gives none. */
export const soundFile = (f: { type: string; name?: string }): boolean => f.type.startsWith("audio/") || (!f.type && /\.(wav|mp3|m4a|aac|ogg|flac|aiff?)$/i.test(f.name ?? ""));

/** Whether any of them is in a sound row, or will be. */
export const inSoundRow = (incoming: readonly Incoming[]): boolean => incoming.some((c) => "track" in c.where);
