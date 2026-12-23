import type { CallTool, Inputs, Port, Ref } from "../nodes";
import type { RenderJob } from "@homestudio/contract/api";
import { type StackTimeline, stackReach, stackReference } from "../../cut-bits";
import { cutSpan } from "./cut-span";




export const port = (name: string, kind: Port["kind"], description: string, list?: true): Port => ({ name, kind, description, ...(list ? { list } : {}) });

export const schema = (properties: Record<string, unknown>, required?: string[]) => ({ type: "object", properties, ...(required ? { required } : {}), additionalProperties: false });

/** The one value on a single-valued port. */
export function one(inputs: Inputs, name: string): Ref {
  const v = inputs[name];
  if (!v || Array.isArray(v)) throw new Error(`The input "${name}" must be one value.`);
  return v;
}

export const same = (inputs: Inputs): Inputs => ({ composition: one(inputs, "composition") });

export const text = (v: unknown): string | undefined => (typeof v === "string" && v !== "" ? v : undefined);

/** The params that were given, under these names. */
export const given = (params: Record<string, unknown>, names: string[]): Record<string, unknown> => Object.fromEntries(names.filter((n) => params[n] !== undefined && params[n] !== "").map((n) => [n, params[n]]));

/**
 * What a remembered Claude step reads (708): the prompt it asks with, and the prep record (recipe and each step's state) of every recording its inputs
 * name, a recording's words and sounds being what Claude is shown. It joins the cache key, as Pick units' does.
 */
export const claudeReads = (fallback: string) => async (inputs: Inputs, params: Record<string, unknown>, call: CallTool): Promise<unknown> => {
  const recordings = new Set<string>();
  for (const ref of Object.values(inputs)) {
    for (const r of Array.isArray(ref) ? ref : [ref]) {
      if (r.kind === "tracks") recordings.add(r.id);
      else if (r.kind === "bit" && typeof r.data?.recording === "string") recordings.add(r.data.recording);
    }
  }
  const preps: Record<string, unknown> = {};
  for (const recording of [...recordings].sort()) {
    const { prep } = (await call("recording_tracks", { recording })) as { prep: { recipe: string; steps: { id: string; state: string }[] } | null };
    preps[recording] = prep ? { recipe: prep.recipe, steps: prep.steps.map((x) => [x.id, x.state]) } : null;
  }
  return { prompt: typeof params.prompt === "string" ? params.prompt : fallback, preps };
};

/** The params pick-units shares with its old name. */
export const PICKING = {
  count: { type: "integer", minimum: 1, maximum: 12, default: 3, description: "How many units to pick at most, over the whole recording. Ignored with `per_group`." },
  instructions: { type: "string", default: "", description: "Extra words for {instructions}, a per-run steer such as `no ads`." },
  min_s: { type: "number", minimum: 0, default: 15, description: "The shortest segment offered, in seconds." },
  max_s: { type: "number", minimum: 0, default: 90, description: "The longest segment offered, in seconds." },
  tail_s: { type: "number", minimum: 0, default: 3, description: "Seconds to keep after the closing peak, for {tail_s}." },
};

/**
 * The answers to questions asked together, in the order asked whatever order they came in. Every one is waited for, so a failed one
 * leaves no session running behind its step and the others' answers are kept for Run again; then the first failure, in that order, is thrown.
 * No limit here: the conductor's session slots are the only one.
 */
export async function together<T>(asks: Promise<T>[]): Promise<T[]> {
  const settled = await Promise.allSettled(asks);
  return settled.map((s) => {
    if (s.status === "rejected") throw s.reason;
    return s.value;
  });
}

export const r3 = (n: number) => Math.round(n * 1000) / 1000;

export const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** A composition's name of a recording's file name. */
export const nameOfFile = (recording: string) => recording.split("/").pop()!.replace(/\.[^.]*$/, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "clip";

export type Listed = { path: string; width: number | null; height: number | null; seconds?: number | null };

/** A library recording as the `library` tool lists it, if it is there. */
export async function listedOf(recording: string, call: CallTool): Promise<Listed | undefined> {
  const listed = (await call("library", { q: recording.split("/").pop() })) as { folders: { recordings: Listed[] }[] };
  return listed.folders.flatMap((f) => f.recordings).find((r) => r.path === recording);
}

/** A new empty composition `name` the size of `recording` (1920x1080 for a sound): what Wrap makes, and Mark cuts of a recording's units. */
export async function wrapInto(name: string, found: Listed | undefined, call: CallTool): Promise<void> {
  // ponytail: a sound with no picture is wrapped at 1920x1080.
  await call("create_composition", { name, shots: [], width: found?.width ?? 1920, height: found?.height ?? 1080 });
}

/**
 * Whether a wrap's voice plays its recording whole: from its start, and to its end give or take half a second, since a file's sound
 * often ends a few frames before its picture (a 37 min phone video's 71 ms made every cut of a run wrap the recording anew, 417).
 */
export const playsWhole = (reach: { first: number; end: number }, seconds: number | null | undefined): boolean => reach.first <= 0.05 && (!seconds || reach.end >= seconds - 0.5);

/**
 * The source composition a recording's cuts are ranges of (349): the recording wrapped whole, once. The composition named after it
 * that plays all of it (its one audible recording) is found again on every run; one of that name playing something else is passed
 * over for `<name>-2`…; none, and it is made.
 */
export async function recordingSource(recording: string, call: CallTool): Promise<{ name: string; tl: StackTimeline }> {
  const base = nameOfFile(recording);
  const found = await listedOf(recording, call);
  for (let n = 1; n <= 50; n++) {
    const name = n === 1 ? base : `${base}-${n}`;
    const tl = (await call("timeline", { name }).catch((error: unknown) => {
      if (/\b404\b/.test(messageOf(error))) return null;
      throw error;
    })) as StackTimeline | null;
    if (!tl) {
      await wrapInto(name, found, call);
      await call("add_recording", { name, recording });
      return { name, tl: (await call("timeline", { name })) as StackTimeline };
    }
    try {
      const reach = stackReach(tl, name, stackReference(tl, name) === recording ? recording : "");
      if (playsWhole(reach, found?.seconds)) return { name, tl };
    } catch {
      /* it plays something else, or not all of it: the next name */
    }
  }
  throw new Error(`No composition plays ${recording} whole, and the 50 names after it are taken.`);
}

/** The one thing a step that takes a composition or a cut (349) was given. */
export function subject(inputs: Inputs): Ref {
  const given = [inputs.composition, inputs.cut].filter((v): v is Ref => !!v && !Array.isArray(v));
  if (given.length !== 1) throw new Error("Wire a composition or a cut into it, one of the two.");
  return given[0]!;
}

/** The source composition a cut is a range of. */
export const sourceOfCut = (cut: Ref): string => {
  const source = cut.data?.source;
  if (typeof source !== "string" || source === "") throw new Error(`The cut ${cut.id} names no source composition.`);
  return source;
};

/** The composition a step acts on: the one it was given, or the source of the cut it was given. */
export const actsOn = (inputs: Inputs): string => {
  const it = subject(inputs);
  return it.kind === "cut" ? sourceOfCut(it) : it.id;
};

/** What a shaping step makes: what it was given, on the port of its kind. */
export const passOn = (inputs: Inputs): Inputs => {
  const it = subject(inputs);
  return it.kind === "cut" ? { cut: it } : { composition: it };
};

export const COMPOSITION_OR_CUT = (does: string): Port[] => [
  { ...port("composition", "composition", `The composition to ${does}.`), optional: true },
  { ...port("cut", "cut", `Or a cut (a range of its source) to ${does}.`), optional: true },
];

/** What `voice_words` answered for an item, by its inputs: the cut's span is read as the step runs, so the call is `before`'s. */
export const wordsRead = new WeakMap<Inputs, unknown>();

export const readWords = (heard: boolean) => async (inputs: Inputs, _params: unknown, call: CallTool): Promise<void> => {
  const it = subject(inputs);
  const span = it.kind === "cut" ? await cutSpan(it, call) : {};
  wordsRead.set(inputs, await call("voice_words", { name: actsOn(inputs), ...span, heard }));
};

export const WORDS_OUT = (how: string): Port => port("words", "words", `The voice's words over the stretch, ${how}: one value per scene, each word's start and end in the voice recording's seconds (\`shift\` to the composition's).`, true);

/** The cut an approved value is of, if it is of one (349). */
export const approvedCut = (inputs: Inputs): string | undefined => text(one(inputs, "approved").data?.cut);

/** The jobs a render tool answered: a list, one, or a cut's `{ jobs }`. */
export const jobsIn = (answer: unknown): RenderJob[] => (answer && typeof answer === "object" && Array.isArray((answer as { jobs?: unknown }).jobs) ? (answer as { jobs: RenderJob[] }).jobs : ([] as RenderJob[]).concat(answer as RenderJob | RenderJob[]));

export const renderRef = (kind: "render" | "stills") => (j: RenderJob): Ref => ({ kind, id: j.render ?? j.id, data: { composition: j.composition, format: j.format, ...(j.cut ? { cut: j.cut } : {}) } });
