import type { FastifyInstance, FastifyReply } from "fastify";
import * as z from "zod/v4";
import type { AppliedLook, AudioClipEdit, AudioTrackEdit, CutBit, CutBitsAnswer, CutBits, Recording } from "@homestudio/contract/api";
import { placedLeaves } from "@homestudio/contract/scenes";
import { evaluateNamed, QueryError, type Span } from "@homestudio/contract/tracks";
import { BrandError, type Brands } from "./brands";
import { CompositionError, type Compositions } from "./compositions/compositions";
import { LibraryError, split } from "./library";
import { applyLook, checkLook } from "./looks";
import type { ToolDeclaration } from "./operations";
import { StoreError } from "./store";
import { TrackError } from "./tracks/edits";
import { trackReader, type BitRetitled, type TrackRoutesDeps } from "./tracks/routes";
import { notReady } from "./tracks/tools";
import { clipAt } from "./workflows/nodes/sync";

/**
 * Claude cuts a set (HomeStudio map prep-recipes, ticket 164): a recording's segments (the bits a `sections` step found)
 * made into a new composition, each one a scene that plays the recording by reference at the segment's edges, in order,
 * named for its title, with the recording's voice on a voice track under them, cut to each bit and a margin (318). It is always a
 * new composition: a name that is taken is a 409 and nothing existing is read for writing (ticket 150: Claude cuts and
 * picks alone, never into the owner's cut, and says why it picked; the owner prunes after). One tool, `cut_bits`.
 *
 * Nothing here knows what a segment is: a track of segments, whatever its label, is cut the same way, and a scored
 * query is named by the caller (`score`), never assumed.
 */

export interface CutBitsDeps extends Pick<TrackRoutesDeps, "store" | "recipeQueries"> {
  /** `Library` itself fits. */
  library: { root: string; read(rec: string): Promise<Recording> };
  compositions: Compositions;
  /** The brand kits a `look` is made from; without them a `look` is refused. */
  brands?: Brands;
}

/** A segment shorter than this plays nothing worth a scene: one frame at the timeline's 30 fps. */
const FRAME = 1 / 30;
const r3 = (x: number): number => Math.round(x * 1000) / 1000;

export function registerCutBits(app: FastifyInstance, deps: CutBitsDeps): void {
  const fail = (reply: FastifyReply, error: unknown) => {
    if (error instanceof LibraryError || error instanceof TrackError || error instanceof CompositionError || error instanceof BrandError) return reply.code(error.status).send({ error: error.status === 404 ? "not_found" : error.status === 409 ? "conflict" : "bad_request", message: error.message });
    if (error instanceof QueryError) return reply.code(400).send({ error: "bad_request", message: error.message });
    if (error instanceof StoreError) return reply.code(409).send({ error: "conflict", message: error.message });
    throw error;
  };
  const body = {
    type: "object",
    required: ["name"],
    additionalProperties: false,
    properties: {
      name: { type: "string", minLength: 1, maxLength: 100 },
      track: { type: "string", minLength: 1 },
      segments: { type: "array", minItems: 1, maxItems: 500, items: { type: "string", minLength: 1 } },
      query: { type: "string", minLength: 1 },
      score: { type: "string", minLength: 1 },
      span: { type: "object", required: ["from", "to"], additionalProperties: false, properties: { from: { type: "number", minimum: 0 }, to: { type: "number", minimum: 0 } } },
      title: { type: "string", maxLength: 200 },
      stale: { type: "boolean" },
      source: { type: "object", additionalProperties: false, properties: { run: { type: "string" }, item: { type: "string" } } },
      unit: { type: "object", required: ["marks"], properties: { reason: { type: "string" }, marks: { type: "array", items: { type: "object", required: ["name", "at"], properties: { name: { type: "string" }, at: { type: "number" }, word: { type: "string" } } } }, score: { type: "number" }, group: { type: "string" } } },
      look: {
        type: "object",
        required: ["brand"],
        additionalProperties: false,
        properties: { brand: { type: "string", minLength: 1 }, title: { type: "string", maxLength: 200 }, performer: { type: "string", maxLength: 200 }, call: { type: "string", maxLength: 200 }, titleSeconds: { type: "number" }, endSeconds: { type: "number" } },
      },
    },
  } as const;
  app.post<{ Params: { folder: string; file: string }; Body: CutBits }>("/api/library/recordings/:folder/:file/bits", { schema: { body }, config: { tool: TOOLS.cutBits } }, async (req, reply) => {
    try {
      return reply.code(201).send(await cutBits(deps, `${req.params.folder}/${req.params.file}`, req.body));
    } catch (error) {
      return fail(reply, error);
    }
  });
}

/** What a segment is called as a scene: its title, else its id. */
const calling = (s: { id: string; title?: string }): string => (s.title?.trim() ? s.title : s.id);

/** A stale step the owner caused: a bar they moved on what it reads (`Library.movedBars`), which a cut must not hide. */
const MOVED_BAR = /^the bar of @/;

/**
 * The steps whose results a cut from `capability`'s track stands on, and that are not done: its words and the step that made the track.
 * A step that is only stale (done, its outputs there) with no moved bar says no cause: a module version or a defaulted param that
 * changed since it ran (audio.ffmpeg 1.0.1, sections 1.2.0 made every prepped recording so), so the cut goes ahead on its
 * outputs and says it (`usableStale`, ticket 325). A step queued, running or stale by a moved bar still stops it.
 */
export function staleSteps(recording: Pick<Recording, "prep" | "transcript">, capability: string): { id: string; state: string }[] {
  const steps = relevant(recording, capability).filter((s) => s.state !== "stale" || MOVED_BAR.test(s.why)).map((s) => ({ id: s.id, state: s.state }));
  // A transcript being heard outside any prep job (the library's own queue) is the same: the words are about to change.
  const heard = recording.transcript.state;
  if ((heard === "queued" || heard === "running") && !steps.some((s) => s.id === "words")) steps.unshift({ id: "words", state: heard });
  return steps;
}

/** The stale steps a cut stands on that don't stop it (see `staleSteps`): their outputs are there, from an older module or params. */
export const usableStale = (recording: Pick<Recording, "prep">, capability: string): { id: string; state: string }[] =>
  relevant(recording, capability).filter((s) => s.state === "stale" && !MOVED_BAR.test(s.why)).map((s) => ({ id: s.id, state: "stale" }));

const relevant = (recording: Pick<Recording, "prep">, capability: string) => notReady(recording.prep).filter((s) => s.state !== "failed" && (s.capability === "words" || s.capability === capability));

export async function cutBits(deps: CutBitsDeps, rec: string, request: CutBits): Promise<CutBitsAnswer> {
  split(rec);
  const { compositions } = deps;
  const info = await deps.library.read(rec);
  if (info.missing) throw new CompositionError(409, `${rec} is linked to ${info.linked}, which isn't there now.`);
  if (info.kind !== "video" || !(info.seconds && info.seconds > 0)) throw new CompositionError(400, `${rec} has no picture to cut into scenes: only a video recording is cut into bits.`);
  if (request.segments !== undefined && request.query !== undefined) throw new TrackError(400, "Pick the segments by their ids (`segments`) or by a saved query (`query`), not both.");
  const read = await trackReader(deps).read(rec);

  // The track: the one asked for, else the one a `sections` step made.
  const tracks = read.tracks.filter((t): t is Extract<typeof t, { kind: "segments" }> => t.kind === "segments");
  const listed = tracks.map((t) => t.id).join(", ") || "none";
  let track = request.track === undefined ? undefined : tracks.find((t) => t.id === request.track);
  if (request.track !== undefined && !track) throw new TrackError(404, `${rec} has no segments track "${request.track}". It has: ${listed}.`);
  if (!track) {
    const made = tracks.filter((t) => t.made.capability === "sections");
    if (made.length > 1) throw new TrackError(400, `${rec} has more than one sections track (${made.map((t) => t.id).join(", ")}): name the one to cut in \`track\`.`);
    if (made.length === 0) throw new TrackError(409, `${rec} has no sections track yet (segments tracks it has: ${listed}). Run its prep first, with \`prep\`, or name a segments track in \`track\`.`);
    track = made[0]!;
  }

  // Never cut from words or bits the prep says are about to change, without saying so (ticket 155).
  const stale = staleSteps(info, track.made.capability);
  if (stale.length > 0 && request.stale !== true) {
    // A bar the owner moved on the laughs a step cuts on is the usual cause, and has its own way out.
    const moved = (info.prep?.steps ?? []).filter((s) => s.state === "stale" && stale.some((x) => x.id === s.id) && MOVED_BAR.test(s.why));
    if (moved.length > 0) {
      const says = moved.map((s) => `its ${s.id} step is stale: ${s.why}`).join("; ");
      throw new CompositionError(409, `Not cutting ${rec}: ${says}, and the ${track.id} were cut on what that bar found. To rank the bits, move a scoring query's own bar instead (a \`score\` query that counts its own laughs), which runs nothing; put this bar back to cut the ${track.id} as they are; or run the prep again with \`prep\` (\`steps\`, \`force: true\`) to cut new ones. To cut from what is there anyway, say so and pass \`stale: true\`.`);
    }
    const says = stale.map((s) => `its ${s.id} step is ${s.state}`).join(" and ");
    throw new CompositionError(409, `Not cutting ${rec}: ${says}, so the ${track.id} may not be what the recording says now. Wait for the prep (\`library\` shows it) or run it again with \`prep\` (\`steps\`, \`force: true\`); to cut from what is there anyway, say so and pass \`stale: true\`.`);
  }

  // The segments: all of them, the ids asked for, or the ones a saved query's spans name.
  let chosen = track.segments;
  if (request.segments !== undefined) {
    const by = new Map(track.segments.map((s) => [s.id, s]));
    const unknown = request.segments.filter((id) => !by.has(id));
    if (unknown.length > 0) throw new TrackError(404, `The ${track.id} track has no segment ${unknown.map((id) => `"${id}"`).join(", ")}. It has: ${track.segments.map((s) => s.id).join(", ")}.`);
    const ids = new Set(request.segments);
    chosen = track.segments.filter((s) => ids.has(s.id));
  } else if (request.query !== undefined) {
    const { query, result } = evaluateNamed(request.query, read.set);
    if (!Array.isArray(result)) throw new TrackError(400, `@${query.handle} returns a curve: a query that picks segments returns spans that name them.`);
    const ids = new Set(result.flatMap((s) => s.ids ?? []));
    chosen = track.segments.filter((s) => ids.has(s.id));
    if (chosen.length === 0) throw new TrackError(400, `@${query.handle} names none of the ${track.id} track's segments (its spans carry their ids when they come from \`spans\`, \`within\`, \`near\`, \`minLength\` or \`score\` of that track).`);
  }
  chosen = [...chosen].sort((a, b) => a.start - b.start || a.end - b.end);
  // One segment may be cut at a span of its own: a unit picked inside it plays to its end, not the segment's (338).
  if (request.span && chosen.length !== 1) throw new TrackError(400, "A `span` cuts one segment: name it in `segments`.");

  // What each one scored, when a score query is named: by the span that carries its id.
  let scored: Span[] = [];
  if (request.score !== undefined) {
    const { query, result } = evaluateNamed(request.score, read.set);
    if (!Array.isArray(result)) throw new TrackError(400, `@${query.handle} returns a curve, which can't score segments: name a \`score\` query over the track.`);
    scored = result;
  }

  const bits: { id: string; title: string | null; tags: string[]; from: number; to: number; span: Span | undefined }[] = [];
  const skipped: string[] = [];
  for (const s of chosen) {
    const from = r3(Math.max(0, request.span?.from ?? s.start));
    const to = r3(Math.min(request.span?.to ?? s.end, info.seconds!));
    if (to - from < FRAME) {
      skipped.push(s.id);
      continue;
    }
    bits.push({ id: s.id, title: s.title ?? null, tags: s.tags ?? [], from, to, span: scored.find((x) => x.ids?.includes(s.id)) });
  }
  if (bits.length === 0) throw new TrackError(400, `Nothing to cut: the ${track.id} track's chosen segments are all shorter than a frame.`);
  if (request.look && !deps.brands) throw new CompositionError(400, "This engine has no brand kits to dress a cut in.");
  // The look's brand and lengths before anything is cut: a brand id mistyped refuses the cut, never cuts it and takes it away again.
  if (request.look) await checkLook(deps.brands!, request.look);

  // A new composition, never an existing one: a taken name is the 409 `create` makes. A failure after that takes it away again.
  // It says what it was cut from and what it holds (gig-stress-test 330 R2): the recording's span, and the unit a step picked.
  const name = request.name;
  const source = { source: rec, kind: "recording", from: bits[0]!.from, to: Math.max(...bits.map((b) => b.to)), ...request.source };
  const meta = { source: JSON.stringify(source), ...(request.unit ? { unit: JSON.stringify(request.unit) } : {}) };
  await compositions.create({ name, shots: [], width: Math.round(info.width ?? 1920), height: Math.round(info.height ?? 1080), ...(request.title ? { title: request.title } : {}), meta });
  const made: CutBit[] = [];
  try {
    // Every scene is one change: one Undo takes the whole cut back (to the empty composition), one Redo brings it back.
    const detail = await compositions.asOneChange(name, `cut ${bits.length} ${bits.length === 1 ? "bit" : "bits"} of ${rec}`, async () => {
      let detail = await compositions.read(name);
      for (const bit of bits) {
        detail = await compositions.addRecording(name, rec, undefined, { from: bit.from, to: bit.to }, bit.title ?? bit.id);
        const scene = detail.shotsInOrder.at(-1)!;
        made.push({
          slot: scene.slot,
          segment: bit.id,
          title: bit.title,
          tags: bit.tags,
          from: bit.from,
          to: bit.to,
          seconds: r3(bit.to - bit.from),
          at: r3(scene.start),
          ...(bit.span?.scores ? { scores: bit.span.scores } : {}),
          ...(bit.span?.rank !== undefined ? { rank: bit.span.rank } : {}),
        });
      }
      return detail;
    });
    // The look after the cut, as its own change (it is one in the studio too): the first Undo takes it off and leaves the bits.
    // Titled only as the look says: a bit's title can name its punchline (gig-stress-test 327).
    let look: AppliedLook | undefined;
    if (request.look) look = await applyLook({ brands: deps.brands!, compositions }, name, request.look);
    const seconds = look ? (await compositions.read(name)).seconds : detail.seconds;
    return {
      composition: name,
      recording: rec,
      track: track.id,
      bits: made,
      seconds: r3(seconds),
      skipped,
      scoredBy: request.score ?? null,
      staleSteps: [...stale, ...usableStale(info, track.made.capability).filter((u) => !stale.some((x) => x.id === u.id))],
      voice: info.voice && detail.audio.clips.length > 0,
      ...(look ? { look } : {}),
    };
  } catch (error) {
    await compositions.remove(name).catch(() => undefined);
    throw error;
  }
}

/**
 * A short takes its bit's title when the bit is named after it was made (loose-ends 187). A short is a composition
 * with one scene of the recording, at a bit's edges as they were when it was cut; its title was fixed then, to the
 * bit's title, else the label's name, else its own name. It takes the new one only while it still says one of those:
 * a title the owner set is never touched. A scene's slot is an address cues and anchors name, so it stays.
 * Each retitle is its own change in the composition.
 */
export async function retitleShorts(compositions: Pick<Compositions, "playingRecording" | "read" | "setAbout">, rec: string, changes: BitRetitled[]): Promise<string[]> {
  const retitled: string[] = [];
  for (const name of await compositions.playingRecording(rec)) {
    const detail = await compositions.read(name);
    const plays = placedLeaves(detail.shotsInOrder).filter((l) => l.recording === rec);
    if (plays.length !== 1) continue;
    const scene = plays[0]!;
    const change = changes.find((c) => Math.abs(scene.head - c.from) < 0.002 && Math.abs(scene.seconds * scene.rate - (c.to - c.from)) < 0.002);
    if (!change || detail.title === change.now || ![name, ...change.was].includes(detail.title)) continue;
    await compositions.setAbout(name, { title: change.now });
    retitled.push(name);
  }
  return retitled;
}

/**
 * A span of a stack placed on a cut (gig-stress-test 332): what cut-bits does with a stack, and what a recut does again. A
 * stack (from Stack) plays its reference recording's sound, a scene of each camera and each lapel on a track of its own; a cut
 * of it plays a span of the reference, every camera scene in that span and every other sound there, each moved to be in sync
 * at the cut's middle by Sync's offsets and drift. The plan is made before anything is written, so a span the stack doesn't
 * play is refused with nothing changed; placing it is the same calls for a new cut and a recut.
 */

/** A stack as a cut reads it: the `timeline` tool's answer, in part. */
export type StackTimeline = {
  width: number;
  height: number;
  scenes: StackScene[];
  audio: { tracks: { n: number; label: string; clips: { id: string; recording?: string | null; start: number; duration: number; mediaStart: number; fileFrom?: number; volume: number }[] }[] };
};
type StackScene = { recording?: string; start: number; end: number; head: number; rate: number; scenes?: StackScene[] };
/** Where Sync placed a clip on the reference: its second 0 at `offset_s`, its clock `drift_ppm` fast. */
export type SyncedClip = { recording: string; offset_s: number; drift_ppm: number };

/** What a cut's span is placed with: the tools for cut-bits' node, the compositions themselves for a recut. */
export interface SpanPlacer {
  addRecording(recording: string, span: { from: number; to: number }): Promise<{ audio: { clips: { id: string; recording?: string | null; volume: number }[] } }>;
  editClip(id: string, change: AudioClipEdit): Promise<unknown>;
  editTrack(n: number, change: AudioTrackEdit): Promise<unknown>;
}

/** A stack's span, planned: the reference's seconds it plays (`from`, `to`), the stack's seconds less the reference's (`shift`), each camera scene and each other sound. */
export interface StackPlan {
  reference: string;
  from: number;
  to: number;
  shift: number;
  scenes: { recording: string; from: number; to: number }[];
  sounds: { recording: string; from: number; to: number; start: number; track: number; label: string; volume: number }[];
  /** How much later each recording plays here than the stack has it, by recording: what a render of the span (a range's) moves it by (two-new-shows 437). */
  shifts: Record<string, number>;
}

/** A short's sound fades out over this many s at its cut (ticket 328). */
const FADE_S = 0.4;
/** The recording's second a clip plays from: its `mediaStart` is in its file's seconds, and a slice of a recording starts at `fileFrom` of it. */
const playsFrom = (k: { mediaStart: number; fileFrom?: number }) => k.mediaStart + (k.fileFrom ?? 0);
const leaves = (scenes: StackScene[]): StackScene[] => scenes.flatMap((s) => (s.scenes ? leaves(s.scenes) : [s]));

/** The recording a stack is on: the one recording it plays audibly, else (lapels heard too) the one on A1 that no scene shows, as Stack lays its recorder (349). */
export function stackReference(tl: StackTimeline, source: string): string {
  const audible = new Set(tl.audio.tracks.flatMap((t) => t.clips).filter((k) => k.recording && k.volume > 0).map((k) => k.recording!));
  const shown = new Set(leaves(tl.scenes).map((s) => s.recording));
  const first = new Set((tl.audio.tracks.find((t) => t.n === 1)?.clips ?? []).filter((k) => k.recording && k.volume > 0 && !shown.has(k.recording)).map((k) => k.recording!));
  if (audible.size !== 1 && first.size === 1) return [...first][0]!;
  if (audible.size !== 1) throw new CompositionError(409, `"${source}" names no reference recording and has no single audible recording to take as one: only a stack from Stack can be cut.`);
  return [...audible][0]!;
}

/** The stack's seconds less its reference's, and the reference's seconds it plays, from its sound of the reference. */
export function stackReach(tl: StackTimeline, source: string, reference: string): { shift: number; first: number; end: number } {
  const voices = tl.audio.tracks.flatMap((t) => t.clips).filter((k) => k.recording === reference && k.volume > 0).sort((a, b) => a.start - b.start);
  if (!voices.length) throw new CompositionError(409, `"${source}" has no sound of ${reference} to cut.`);
  return { shift: playsFrom(voices[0]!) - voices[0]!.start, first: playsFrom(voices[0]!), end: voices.reduce((m, k) => Math.max(m, playsFrom(k) + k.duration), 0) };
}

/** Span `want` of the reference (its seconds) planned on a stack: clipped to what the stack plays of it, each clip placed by `clips` (aligned as the stack has them when it names none). */
export function planStackSpan(tl: StackTimeline, source: string, reference: string, clips: SyncedClip[], want: { from: number; to: number }): StackPlan {
  const { shift, first, end } = stackReach(tl, source, reference);
  // The composition's seconds are the reference's less `shift`.
  const from = r3(Math.max(want.from, first));
  const to = r3(Math.min(want.to, end));
  if (to - from < FRAME) throw new CompositionError(400, `The span (${want.from} to ${want.to} s) is outside what "${source}" plays of ${reference} (${r3(first)} to ${r3(end)} s).`);
  // Each clip Sync placed is moved to be in sync at the cut's middle (ticket 319): `at` is the clip's second the stack plays
  // there, and the shift is how far that is from where its offset and drift put the reference's middle. A stack that names no
  // offsets (sent as a run input) keeps its own alignment.
  // ponytail: one offset at the cut's middle, not a playback rate: a ≤90 s short is within 2 ms at 40 ppm, a longer cut is out
  // by drift × half its length at its ends.
  const middle = (from + to) / 2;
  const shiftOf = (recording: string, at: number) => {
    const p = clips.find((c) => c.recording === recording);
    return p ? clipAt(p, middle) - at : 0;
  };
  // ponytail: one shift per recording, the one of its scene or clip that plays at the middle (else its first in the span); a
  // camera laid as several scenes with their own heads is out by their difference in a range across them.
  const shifts: Record<string, number> = {};
  const shifted = (recording: string, d: number, atMiddle: boolean) => {
    if (atMiddle || shifts[recording] === undefined) shifts[recording] = r3(d);
    return d;
  };
  const scenes = leaves(tl.scenes)
    .filter((s) => s.recording && Math.min(s.end, to - shift) - Math.max(s.start, from - shift) > 0.05)
    .map((s) => {
      const o0 = Math.max(s.start, from - shift);
      const o1 = Math.min(s.end, to - shift);
      const d = shifted(s.recording!, shiftOf(s.recording!, s.head + (middle - shift - s.start) * s.rate), s.start <= middle - shift && middle - shift < s.end);
      return { recording: s.recording!, from: r3(Math.max(0, s.head + (o0 - s.start) * s.rate + d)), to: r3(s.head + (o1 - s.start) * s.rate + d) };
    });
  if (!scenes.length) throw new CompositionError(400, `No scene of "${source}" plays between ${from} and ${to} s of ${reference}.`);
  // Every other sound the stack plays in the range comes too (a lapel, on a track of its own: a short's sound is the
  // recorder and the lapel), clipped to it, at its gain, on a track labelled as the stack's; the stack's tracks keep their order from A2.
  const tracks = new Map<number, number>();
  const sounds: StackPlan["sounds"] = [];
  for (const t of tl.audio.tracks) {
    for (const k of t.clips) {
      if (!k.recording || k.recording === reference || !(k.volume > 0)) continue;
      const o0 = Math.max(k.start, from - shift);
      const o1 = Math.min(k.start + k.duration, to - shift);
      if (o1 - o0 <= 0.05) continue;
      const d = shifted(k.recording, shiftOf(k.recording, playsFrom(k) + middle - shift - k.start), k.start <= middle - shift && middle - shift < k.start + k.duration);
      const head = Math.max(0, playsFrom(k) + o0 - k.start + d);
      if (!tracks.has(t.n)) tracks.set(t.n, tracks.size + 2);
      sounds.push({ recording: k.recording, from: r3(head), to: r3(head + o1 - o0), start: r3(o0 - (from - shift)), track: tracks.get(t.n)!, label: t.label, volume: k.volume });
    }
  }
  return { reference, from, to, shift, scenes, sounds, shifts };
}

/**
 * A planned span placed on a cut from `at` s of it, the end of its scenes: the reference's sound, each camera scene with its own
 * sound muted, each other sound on its voice track, and every sound heard fading out over its last 0.4 s (ticket 328), so the cut, a breath after
 * the laugh or right before the next word, clips nothing.
 */
export async function placeStackSpan(place: SpanPlacer, plan: StackPlan, at = 0): Promise<void> {
  // The recorder stays at full gain under a lapel (owner, 2026-10-31: the best sound is the voice, the room keeps the laughs): on
  // the gig of 2026-10-30 a lapel's speech already sits 20–24 dB over the recorder's bleed of it, and the laughs are 18 dB under it.
  const voice = await place.addRecording(plan.reference, { from: plan.from, to: plan.to });
  const heard = voice.audio.clips.filter((k) => k.recording === plan.reference && k.volume > 0).map((k) => k.id);
  // A sound recording is put on at 0 s: moved to `at` before anything else plays there (a recut after a look's title card).
  if (at) for (const id of heard) await place.editClip(id, { start: at });
  // Each camera scene goes on after the last, with its own sound under it, muted. A reference with a picture (a recording wrapped
  // whole, 349) is on already: its sound brought its scene.
  for (const s of plan.scenes) {
    if (s.recording === plan.reference) continue;
    const detail = await place.addRecording(s.recording, { from: s.from, to: s.to });
    for (const k of detail.audio.clips.filter((k) => k.recording === s.recording && k.volume !== 0)) await place.editClip(k.id, { volume: 0 });
  }
  // Each other sound is on a voice track (323: the best voice is the captions'): its words are heard, and where it plays
  // captions read them, not the recorder's on A1, which still plays at full gain.
  const made = new Set<number>();
  for (const s of plan.sounds) {
    const detail = await place.addRecording(s.recording, { from: s.from, to: s.to });
    const placed = detail.audio.clips.filter((c) => c.recording === s.recording).pop();
    if (!placed) throw new CompositionError(409, `${s.recording}'s sound isn't on the cut to place.`);
    // The track made a voice before the lapel moves onto it: off a voice track for a moment, its words' job would be dropped.
    if (!made.has(s.track)) {
      made.add(s.track);
      await place.editTrack(s.track, { label: s.label, voice: true });
    }
    await place.editClip(placed.id, { start: r3(at + s.start), track: s.track, volume: s.volume });
    heard.push(placed.id);
  }
  for (const id of heard) await place.editClip(id, { fadeOut: FADE_S });
}

const where = (args: Record<string, unknown>) => {
  const rec = String(args.recording ?? "");
  const i = rec.indexOf("/");
  return { folder: i < 0 ? rec : rec.slice(0, i), file: i < 0 ? "" : rec.slice(i + 1) };
};

const TOOLS = {
  cutBits: {
    name: "cut_bits", set: "library",
    title: "Cut a recording into bits",
    description:
      "Makes a NEW composition named `name` from a recording's segments track (`sections` by default), referencing video without copying.",
    input: {
      recording: z.string().describe("`<folder>/<file>`, from `library`: a video with its words."),
      name: z.string().min(1).max(100).describe("The new composition's name: lowercase letters, digits and single dashes, not taken by another."),
      track: z.string().min(1).optional().describe("The segments track to cut, from `recording_tracks`; the one a `sections` step made when left out."),
      segments: z.array(z.string().min(1)).min(1).max(500).optional().describe("Cut only the segments with these ids (`recording_tracks`' segments, `bits-3`). Every segment when left out."),
      query: z.string().min(1).optional().describe("Cut only the segments a saved query's spans name, by its handle. Not with `segments`."),
      score: z.string().min(1).optional().describe("A saved `score` query over the track: each scene's answer carries its scores and rank."),
      span: z.object({ from: z.number().min(0), to: z.number().min(0) }).optional().describe("With one segment in `segments`: cut this span of the recording (its seconds) instead of the segment's own edges, for a moment inside a bit."),
      title: z.string().max(200).optional().describe("The composition's title, as the studio shows it."),
      stale: z.boolean().optional().describe("Cut even where the prep says the words or segments are stale, queued or running. Only after telling the owner."),
      look: z
        .object({
          brand: z.string().min(1).describe("The brand kit's id, from `brands`."),
          title: z.string().max(200).optional().describe("The title card's title; left out, no title card (a bit's title can name its punchline)."),
          performer: z.string().max(200).optional().describe("Who is on screen, exactly as the owner or the recording says it. Never guessed."),
          call: z.string().max(200).optional().describe("The end card's call to action; the brand's own when left out."),
        })
        .optional()
        .describe("Dress the cut in a brand kit's look as it is made."),
    },
    editsComposition: (args: Record<string, unknown>) => (typeof args.name === "string" ? args.name : undefined),
    request: (args: Record<string, unknown>) => {
      const { recording: _recording, ...body } = args;
      return { params: where(args), body };
    },
  },
} satisfies Record<string, ToolDeclaration>;
