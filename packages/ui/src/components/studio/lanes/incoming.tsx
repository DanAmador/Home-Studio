import { useEffect, useRef } from "react";
import { flushSync } from "react-dom";
import type { Recording } from "@homestudio/contract/api";
import { type Timeline, voiceTrack } from "@homestudio/contract/hand-edits";
import { hasFiles } from "@/lib/library";
import { liveValue, useLiveSelect } from "@/lib/live-value";
import { cn } from "@/lib/utils";
import { useAxis } from "../../recipe-editor/timeline";
import { BROUGHT_IN, INSIDE, inMainRow, planAdd, soundsOnly, type Where } from "../bring-in";
import { r3 } from "../composition-helpers";
import { useStudio } from "../studio-context";
import { type CarryHand, followHand, useCarry, useCarryNow, useStudioDnd } from "../timeline-dnd";
import { useStable } from "../tracks";
import type { Incoming, PutIn } from "../use-put-in";
import { useLaneHost } from "./host";
import { rowsAt, type RowsAt, rowUnder } from "./upper-rows";

const NOTHING: readonly Incoming[] = [];
const NO_VALUE = liveValue(NOTHING);
const NO_SLOTS: ReadonlySet<string> = new Set();
const STILL = liveValue({ frame: 0, y: 0 });
/** How wide a file still coming in is drawn, in pixels: its length isn't known yet. */
const COMING_W = 128;

/** What `select` makes of all that is on its way onto the timeline, held or coming in. */
export function useIncoming<S extends string | number | boolean>(putIn: PutIn | undefined, select: (incoming: readonly Incoming[]) => S): [held: S, coming: S] {
  return [useLiveSelect(putIn?.held ?? NO_VALUE, select), useLiveSelect(putIn?.coming ?? NO_VALUE, select)];
}

/** The rows above that something on its way lands in, "2,1". */
export const rowsOf = (incoming: readonly Incoming[]): string => [...new Set(incoming.flatMap((c) => ("row" in c.where && c.where.row > 0 ? [c.where.row] : [])))].join();

/** What is on its way into one row: where it would land while it's held, then in its place until it is there, a file with how much of it has come. */
export function IncomingBlocks({ row, track }: { row?: number; track?: number }) {
  const { putIn, detail, fps } = useStudio();
  const a = useAxis();
  const held = useLiveSelect(putIn?.held ?? NO_VALUE, (v) => v);
  const coming = useLiveSelect(putIn?.coming ?? NO_VALUE, (v) => v);
  const mine = [...held, ...coming].filter(({ where: w }) => ("track" in w ? w.track === track : w.row === row));
  if (!mine.length) return null;
  const secondOf = (w: Where) => {
    const beside = detail.shotsInOrder.find((s) => s.slot === (w.before ?? w.after));
    return !beside ? w.at : w.before !== undefined ? beside.start : beside.start + beside.seconds;
  };
  return (
    <div className="pointer-events-none absolute inset-y-0 z-[18]" style={{ left: track === undefined ? a.gutter : 0 }}>
      {mine.map((c) => {
        const left = a.x(Math.round(secondOf(c.where) * fps));
        if (c.seconds === null && !c.coming) return <div key={c.key} data-landing aria-hidden className="absolute inset-y-0 w-[3px] rounded-full bg-foreground shadow-[0_0_0_1px_var(--background)]" style={{ left: left - 2.5 }} />;
        const width = c.seconds === null ? COMING_W - 4 : Math.max(4, a.x(Math.round((secondOf(c.where) + c.seconds) * fps)) - left - 2);
        const percent = c.coming && Math.round(c.coming.sent * 100);
        return (
          <div
            key={c.key}
            data-stand-in={c.name}
            data-refused={c.refused || undefined}
            className={cn("absolute inset-y-1 flex flex-col justify-center overflow-hidden rounded-md border border-dashed bg-card/95 px-2 type-small", c.refused ? "border-destructive text-destructive" : "border-primary text-foreground")}
            style={{ left: left + (c.coming?.nth ?? 0) * COMING_W, width }}
          >
            <span className="truncate">{c.name}</span>
            {percent !== undefined && (
              <span role="progressbar" aria-label={`Bringing in ${c.name}`} aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100} className="mt-1 block h-1 shrink-0 overflow-hidden rounded-full bg-foreground/15">
                <span className="block h-full rounded-full bg-primary" style={{ width: `${percent}%` }} />
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** Where everything there already is, to see whether what comes in moves any of it. */
const looksOf = (t: Timeline) => [...t.clips, ...(t.above ?? [])].map((c) => `${c.slot}@${c.start}^${"row" in c ? c.row : 0}`).join() + t.sounds.map((s) => `${s.id}@${s.start}`).join();

/** Something from outside the timeline held over it. */
interface Session {
  /** Null for files from the computer: how long they are isn't known. */
  recordings: readonly Recording[] | null;
  ready?: () => Promise<boolean>;
  /** Nothing to see in it. */
  sound: boolean;
  rows: RowsAt | null;
  row: number;
  shown: string;
  looks: string;
  /** Where letting go puts it; null: nowhere. */
  where: Where | null;
  why: string | null;
  hand: CarryHand | null;
  /** The row that would open for it, and since when it's over it. */
  opening: { row: number; since: number } | null;
}

const EDGE = -1e6;
/** How long it rests where a new row would open before one does, in ms: on its way down to the main row it passes there, and nothing may move from under it. */
const REST = 250;

/**
 * Recordings from Media and files from the computer carried over the timeline (editor-by-hand 837): the rows are drawn as
 * letting go would leave them, by the edit that would be sent, with what comes in where it would land; files, whose length
 * isn't known yet, as a line. Sound alone goes in a sound row wherever it's held.
 */
export function MediaCarry({ putIn }: { putIn: PutIn }) {
  const { fps, locked, refuse } = useStudio();
  const { level, showTrial } = useLaneHost();
  const { setCarry, snapMove, holdPoints } = useStudioDnd();
  const carried = useCarryNow();
  const a = useAxis();
  const axis = useRef(a);
  axis.current = a;
  const here = useRef<HTMLSpanElement>(null);
  const session = useRef<Session | null>(null);
  // Let go, and drawn where it landed until the answer.
  const settling = useRef(false);
  const inside = !!level?.path.length;

  const begin = (recordings: readonly Recording[] | null, sound: boolean, ready?: () => Promise<boolean>) => {
    if (settling.current) {
      settling.current = false;
      putIn.held.set(NOTHING);
      showTrial?.(null);
    }
    session.current = { recordings, ready, sound, rows: null, row: 0, shown: "", looks: "", where: null, why: null, hand: null, opening: null };
  };
  const quiet = () => {
    setCarry(null);
    holdPoints(false);
    snapMove([], 0, 1, true);
  };
  /** Held over nothing: the timeline as it is. */
  const clear = (s: Session) => {
    if (!s.rows) return;
    Object.assign(s, { rows: null, row: 0, shown: "", looks: "", where: null, why: null });
    putIn.held.set(NOTHING);
    showTrial?.(null);
    quiet();
  };

  /** Undefined while it isn't known yet: a new row is about to open. */
  const place = (s: Session, hand: CarryHand): Where | null | undefined => {
    const pinned = document.querySelector("[data-held-rows]")?.getBoundingClientRect().bottom ?? 0;
    const soundRow =
      hand.y < pinned
        ? undefined
        : [...hand.scroller.querySelectorAll<HTMLElement>("[data-sound-row]")].find((el) => {
            const b = el.getBoundingClientRect();
            return hand.y >= b.top && hand.y < b.bottom;
          });
    const row = soundRow || inside ? 0 : rowUnder(s.rows!, hand.y, s.row);
    if (!soundRow && inside && !s.sound) return null;
    if (!row || s.sound || row === s.row || s.rows!.above.some((r) => r.n === row)) s.opening = null;
    else {
      if (s.opening?.row !== row) {
        s.opening = { row, since: performance.now() };
        setTimeout(() => session.current === s && s.opening && s.hand && follow(s, s.hand), REST + 5);
      }
      if (performance.now() - s.opening.since < REST) return undefined;
    }
    const { timeline } = putIn.now();
    if (!soundRow && !s.sound && (!row || !timeline.clips.length)) {
      snapMove([], 0, 1, true);
      return inMainRow(timeline, Math.max(0, hand.frame / fps));
    }
    const long = Math.round((s.recordings ?? []).reduce((sum, r) => sum + (r.seconds ?? 0), 0) * fps);
    const start = Math.max(0, EDGE + snapMove(long ? [EDGE, EDGE + long] : [EDGE], hand.frame - EDGE, hand.pxPerFrame, hand.free));
    const at = r3(start / fps);
    return soundRow ? { track: Number(soundRow.dataset.soundRow), at } : { row, at };
  };

  const follow = (s: Session, hand: CarryHand) => {
    s.hand = hand;
    if (hand.away || !hand.inside) {
      s.opening = null;
      return clear(s);
    }
    if (!s.rows) {
      s.rows = rowsAt();
      holdPoints(true);
    }
    const where = place(s, hand);
    // What is shown stays, and is what letting go does.
    if (where === undefined) return;
    const { timeline, version } = putIn.now();
    // In the main row only the place counts, not the moment.
    const next = where?.before ?? where?.after;
    const shown = where ? JSON.stringify([version, next === undefined ? where : [where.before, where.after]]) : "nowhere";
    if (shown === s.shown) return;
    s.shown = shown;
    s.where = where;
    s.why = where ? null : INSIDE;
    s.row = where && "row" in where && !s.sound ? where.row : 0;
    const plan = where && s.recordings ? planAdd(timeline, s.recordings, where) : null;
    if (typeof plan === "string") s.why = plan;
    const beside = where && "row" in where && !s.sound && where.row === 0;
    let held: readonly Incoming[] = NOTHING;
    let line: number | null = null;
    if (where && plan && typeof plan !== "string") {
      held = plan.lands.map((l) => ({ key: l.key, name: l.name, seconds: l.seconds, where: l.track === undefined ? { row: l.row!, at: l.start } : { track: l.track, at: l.start } }));
      if (beside) line = Math.round(plan.lands[0]!.start * fps);
    } else if (where && plan) {
      if (!beside) held = [{ key: "refused", name: s.recordings!.map((r) => r.file).join(", "), where, seconds: s.recordings!.reduce((sum, r) => sum + (r.seconds ?? 0), 0), refused: true }];
    } else if (where && locked && !s.sound && "row" in where) s.why = BROUGHT_IN;
    else if (where && beside) {
      const clip = timeline.clips.find((c) => c.slot === next);
      line = Math.round((clip ? clip.start + (where.before === undefined ? clip.seconds : 0) : 0) * fps);
    } else if (where) held = [{ key: "files", name: "", seconds: null, where: "row" in where && s.sound ? { track: voiceTrack(timeline.tracks), at: where.at } : where }];
    const around = plan && typeof plan !== "string" ? plan.around : null;
    const looks = around && looksOf(around) !== looksOf(timeline) ? version + looksOf(around) : "";
    flushSync(() => {
      putIn.held.set(held);
      if (looks !== s.looks) showTrial?.(looks ? putIn.around(plan as Exclude<typeof plan, string | null>) : null);
      setCarry({ clips: NO_SLOTS, sounds: NO_SLOTS, from: 0, line, at: STILL, room: !!looks });
    });
    s.looks = looks;
  };

  /** Let go: true when it goes in, where it is drawn. Else why not, unless it was over nothing. */
  const letGo = (hand: CarryHand | null): Session | null => {
    const s = session.current;
    session.current = null;
    if (!s) return null;
    if (hand) follow(s, hand);
    // Let go there at once, with nothing shown yet: the new row is meant.
    if (hand && s.opening && !s.where) {
      s.opening.since = -Infinity;
      follow(s, hand);
    }
    const { where, why, rows } = s;
    if (!where || why || !rows) {
      clear(s);
      if (why === BROUGHT_IN) locked?.();
      else if (why) refuse(why);
      return null;
    }
    return s;
  };

  useCarry("recording", {
    lift: (_id, { recordings, ready }) => {
      if (!recordings?.length) return false;
      begin(recordings, soundsOnly(recordings), ready);
      return true;
    },
    move: (hand) => session.current && follow(session.current, hand),
    drop: (hand) => {
      const s = letGo(hand);
      if (!s) return;
      settling.current = true;
      putIn.put(s.recordings!, s.where!, s.ready);
      quiet();
    },
    back: () => {
      if (session.current) clear(session.current);
      session.current = null;
    },
  });

  // Drawn as it is once what was let go is there, or can't be; something else carried meanwhile draws its own.
  useEffect(
    () =>
      putIn.held.subscribe(() => {
        if (!settling.current || putIn.held.get().length) return;
        settling.current = false;
        showTrial?.(null);
      }),
    [putIn, showTrial],
  );
  useEffect(() => {
    if (!carried || !settling.current) return;
    settling.current = false;
    putIn.held.set(NOTHING);
  }, [carried, putIn]);

  // Files from the computer: the browser's own drag, whose events alone say where it is.
  const following = useRef<ReturnType<typeof followHand> | null>(null);
  const over = useStable((e: DragEvent, scroller: HTMLElement) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.dataTransfer!.dropEffect = "copy";
    if (following.current) return;
    const files = Array.from(e.dataTransfer!.items).filter((i) => i.kind === "file");
    begin(null, files.length > 0 && files.every((i) => i.type.startsWith("audio/")));
    following.current = followHand({ scroller, pressed: e, outside: true, axis: () => axis.current, kinds: ["dragover"], move: (hand) => session.current && follow(session.current, hand) });
  });
  const stop = () => {
    const hand = following.current?.hand() ?? null;
    following.current?.stop();
    following.current = null;
    return hand;
  };
  const away = useStable(() => {
    if (!following.current) return;
    stop();
    if (session.current) clear(session.current);
    session.current = null;
  });
  const drop = useStable((e: DragEvent) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    const files = [...e.dataTransfer!.files];
    const s = letGo(stop());
    if (!s) return;
    const { where } = s;
    clear(s);
    putIn.files(files, where!);
  });
  useEffect(() => {
    const scroller = here.current?.closest<HTMLElement>("[data-timeline-scroller]");
    if (!scroller) return;
    const enter = (e: DragEvent) => over(e, scroller);
    const leave = (e: DragEvent) => !scroller.contains(e.relatedTarget as Node | null) && away();
    scroller.addEventListener("dragover", enter);
    scroller.addEventListener("dragleave", leave);
    scroller.addEventListener("drop", drop);
    return () => {
      scroller.removeEventListener("dragover", enter);
      scroller.removeEventListener("dragleave", leave);
      scroller.removeEventListener("drop", drop);
      away();
    };
  }, [over, away, drop]);
  return <span ref={here} hidden />;
}
