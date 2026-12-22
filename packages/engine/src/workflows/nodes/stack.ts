import type { CompositionDetail } from "@homestudio/contract/api";
import type { Inputs, Ref, StepDef } from "../nodes";
import { clipAt, LEVEL_STEP_S } from "./sync";

/**
 * The Stack node (workflows map, ticket 292): one composition of a take's synced clips, on the reference's time. A
 * composition holds no parallel tracks of scenes (scenes butt end to end), so the cameras are laid along the
 * reference's seconds, at each moment by the latest-started camera still running (an earlier one returns when a later one stops), as a scene
 * playing its slice of the recording by reference: a camera may be several scenes, each with its own head. Only the
 * reference's sound plays beside the lapels: it is the one voice clip, each camera's own voice clip is set to gain 0, and each
 * lapel (a clip with no picture but the reference) is a clip of its own at its offset, on a track of its own, as much of it as
 * lies in the composition: at full gain when it is as loud as the reference or louder (a lapel is the voice), and one quieter
 * than the reference (a room recorder under the stage mic, the laughs) at the gain that puts it `UNDER_DB` under it, by Sync's
 * `level_db` (two-new-shows 437): it then keeps the laughs without doubling the voice, and a recorder already that far under
 * a lapel stays at full gain (owner, 2026-10-31). Where Sync read its level along the reference (`levels_db`), it is a clip
 * per stretch at that stretch's gain (`piecesOf`), each placed at its own middle. What a clip lost to the reference's edges, or was left out for, is named with why
 * (ticket 303). Each scene and lapel is placed by Sync's offset at its own middle, its clock's drift included (ticket 319).
 * ponytail: a scene or a lapel plays at rate 1 (a sound clip has no playback rate), so over a 45-minute piece it is up to
 * drift × half its length out at its ends (40 ms at 30 ppm); a cut of the stack places each clip by the offset at its own middle.
 */

type Entry = { path: string; kind: string; seconds: number | null; voice: boolean; width: number | null; height: number | null };
type Detail = Pick<CompositionDetail, "audio">;
/** A clip named in a stack's outputs, with why: left out whole (`skipped`) or cut at an end (`trimmed`). */
type Note = { recording: string; why: string };

/** What a stack is making, by the inputs its item was given: `args` plans it, `before` makes it and may take another name when this one is used. */
const stacking = new WeakMap<Inputs, { name: string; reference: string; skipped?: Note[]; trimmed?: Note[]; clips?: Placed[] }>();
/** A clip as Sync placed it: the reference's time at its first sample and its drift. */
type Placed = { recording: string; offset_s: number; drift_ppm: number; level_db?: number; levels_db?: (number | null)[] };
/** How far under the reference a quieter sound beside it plays, dB: a room recorder at 3 dB under a stage mic doubles the voice, at 8 dB the laughs still come through (two-new-shows 437). */
export const UNDER_DB = 8;
/** The gain a sound `level_db` against the reference plays at: full when it is as loud or louder, else `UNDER_DB` under the reference, never raised. */
export const gainUnder = (level_db: number | undefined): number =>
  level_db === undefined || !(level_db < 0) ? 1 : Math.min(1, Math.round(100 * 10 ** ((-UNDER_DB - level_db) / 20)) / 100);
/** The span of `p`'s own seconds that plays the reference's `lo` to `hi`, by the offset at their middle. */
const spanOf = (p: Placed, lo: number, hi: number) => {
  const head = Math.max(0, clipAt(p, (lo + hi) / 2) - (hi - lo) / 2);
  return { from: r3(head), to: r3(head + hi - lo) };
};

const r3 = (n: number) => Math.round(n * 1000) / 1000;

/**
 * A sound's span `lo` to `hi` of the reference as the clips it is laid as: one per `LEVEL_STEP_S` of the reference its
 * `levels_db` reads, each at its own gain (its whole `level_db`'s where a step reads nothing), neighbours at one gain one
 * clip; one clip at `level_db`'s gain when Sync read no steps. Each is placed by the offset at its own middle.
 */
export function piecesOf(l: Pick<Placed, "level_db" | "levels_db">, lo: number, hi: number): { from: number; to: number; volume: number }[] {
  if (!l.levels_db?.length) return [{ from: lo, to: hi, volume: gainUnder(l.level_db) }];
  const out: { from: number; to: number; volume: number }[] = [];
  for (let k = Math.floor(lo / LEVEL_STEP_S); k * LEVEL_STEP_S < hi; k++) {
    const from = Math.max(lo, k * LEVEL_STEP_S);
    const to = Math.min(hi, (k + 1) * LEVEL_STEP_S);
    if (to - from <= 0.05) continue;
    const volume = gainUnder(l.levels_db[k] ?? l.level_db);
    const last = out[out.length - 1];
    if (last && last.volume === volume) last.to = to;
    else out.push({ from, to, volume });
  }
  return out;
}

export const stack: StepDef = {
  id: "stack",
  name: "Stack synced footage",
  summary: "Builds one composition from a take's cameras and microphones.",
  stage: "bring-in",
  version: "1.3.0",
  about:
    "Builds one composition from a take's cameras and microphones. Makes one new composition of synced clips, named after the take (the reference): a scene per camera clip on the reference's time, each playing until the next one starts, the reference's sound and each lapel (a clip with no picture) audible at its offset on a track of its own (one quieter than the reference, a room recorder, 8 dB under it, by Sync's level_db, as a clip per 300 s at its own gain where Sync read levels_db), and the cameras' own sound muted. What lies outside the reference is cut and named. A reference with a picture, a gap between the cameras, or a camera with no length is refused.",
  takes: [{ name: "offsets", kind: "offsets", description: "Where each clip starts on the reference, from Sync." }],
  makes: [{ name: "composition", kind: "composition", description: "The new composition; `data.recording` is the reference recording; `data.clips` each clip's `recording`, `offset_s` and `drift_ppm` from Sync, by which a cut of it places each clip; `data.skipped` lists `{ recording, why }` for each clip left out (a camera outside the reference, a lapel outside the composition), `data.trimmed` the same for each clip cut at an end." }],
  params: { type: "object", properties: {}, additionalProperties: false },
  lane: "instant",
  tool: "add_recording",
  // A new composition every run: never reused (like wrap).
  cache: false,
  family: "make",
  // The work is `before`'s (a composition made, then calls per clip), so the tool itself is not called.
  args: (inputs) => {
    const o = inputs.offsets;
    if (!o || Array.isArray(o)) throw new Error('The input "offsets" must be one value.');
    const reference = (o.data as { reference?: string } | undefined)?.reference;
    if (!reference) throw new Error("The offsets name no reference.");
    const name = reference.split("/").pop()!.replace(/\.[^.]*$/, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "take";
    stacking.set(inputs, { name, reference });
    return null;
  },
  before: async (inputs, _params, call) => {
    const made = stacking.get(inputs)!;
    const { reference, clips: synced } = (inputs.offsets as Ref).data as { reference: string; clips: { recording: string; offset_s: number; drift_ppm?: number; level_db?: number; levels_db?: (number | null)[] }[] };
    // An offset from before Sync read drift (or one edited at a review) has none: it holds at every moment.
    const clips: Placed[] = synced.map((c) => ({ recording: c.recording, offset_s: c.offset_s, drift_ppm: c.drift_ppm ?? 0, ...(Number.isFinite(c.level_db) ? { level_db: c.level_db } : {}), ...(Array.isArray(c.levels_db) ? { levels_db: c.levels_db } : {}) }));
    made.clips = clips;
    const listed = (await call("library", {})) as { folders: { recordings: Entry[] }[] };
    const all = listed.folders.flatMap((f) => f.recordings);
    const find = (id: string) => {
      const e = all.find((r) => r.path === id);
      if (!e) throw new Error(`${id} isn't in the library.`);
      return e;
    };
    const ref = find(reference);
    if (ref.kind === "video") throw new Error(`The reference ${reference} has a picture: only a sound alone can be stacked on yet.`);
    if (!ref.voice || !(ref.seconds && ref.seconds > 0)) throw new Error(`The reference ${reference} has no sound to play.`);
    const total = ref.seconds;
    // Each camera's span of the reference's seconds, in the order they start; one with no picture is a lapel, laid below as a sound.
    const skipped: Note[] = [];
    const trimmed: Note[] = [];
    const cams: (Placed & { entry: Entry; from: number; end: number })[] = [];
    const lapels: (Placed & { entry: Entry })[] = [];
    for (const c of clips.filter((c) => c.recording !== reference)) {
      const entry = find(c.recording);
      if (entry.kind !== "video") {
        lapels.push({ ...c, entry });
        continue;
      }
      if (!(entry.seconds && entry.seconds > 0)) throw new Error(`${c.recording} has no length to play.`);
      const from = Math.max(0, c.offset_s);
      const end = Math.min(total, c.offset_s + entry.seconds);
      if (end - from <= 0.05) {
        skipped.push({ recording: c.recording, why: `it plays ${r3(c.offset_s)} to ${r3(c.offset_s + entry.seconds)} s of the reference, which is ${r3(total)} s long` });
        continue;
      }
      if (from - c.offset_s > 0.05) trimmed.push({ recording: c.recording, why: `its first ${r3(from - c.offset_s)} s come before the reference starts` });
      if (c.offset_s + entry.seconds - end > 0.05) trimmed.push({ recording: c.recording, why: `its last ${r3(c.offset_s + entry.seconds - end)} s run past the reference's end` });
      cams.push({ ...c, entry, from, end });
    }
    cams.sort((a, b) => a.from - b.from);
    if (!cams.length) throw new Error("No camera clip with a picture is on the reference's sound.");
    // Sweep the reference's time between every start and end: the latest-started camera still running plays; a camera
    // may return after a later one stops, and the same camera's neighbouring pieces are one scene.
    const marks = [...new Set(cams.flatMap((c) => [c.from, c.end]))].sort((x, y) => x - y);
    const plan: { c: (typeof cams)[number]; from: number; cut: number }[] = [];
    for (let i = 0; i + 1 < marks.length; i++) {
      const [lo, hi] = [marks[i]!, marks[i + 1]!];
      if (hi - lo <= 0.05) continue;
      const mid = (lo + hi) / 2;
      const on = cams.filter((c) => c.from <= mid && mid < c.end);
      if (!on.length) throw new Error(`The cameras leave a gap on the reference between ${r3(lo)} s and ${r3(hi)} s.`);
      const c = on.reduce((best, k) => (k.from >= best.from ? k : best));
      const last = plan[plan.length - 1];
      if (last && last.c === c && lo - last.cut <= 0.05) last.cut = hi;
      else plan.push({ c, from: lo, cut: hi });
    }
    if (!plan.length) throw new Error("No camera clip with a picture is on the reference's sound.");
    const t0 = plan[0]!.from;
    const first = plan[0]!.c.entry;
    const size = { width: first.width ?? 1920, height: first.height ?? 1080 };
    const base = made.name;
    for (let n = 1; ; n++) {
      made.name = n === 1 ? base : `${base}-${n}`;
      try {
        await call("create_composition", { name: made.name, shots: [], ...size });
        break;
      } catch (error) {
        if (n >= 50 || !/answered 409\b/.test(error instanceof Error ? error.message : String(error))) throw error;
      }
    }
    // The reference's sound first: one voice clip from 0 s, its head the first camera's start. The composition's 0 s is the reference's t0.
    await call("add_recording", { name: made.name, recording: reference, span: { from: r3(t0), to: r3(plan[plan.length - 1]!.cut) } });
    for (const { c, from, cut } of plan) {
      const detail = (await call("add_recording", { name: made.name, recording: c.recording, span: spanOf(c, from, cut) })) as Detail;
      if (!c.entry.voice) continue;
      const own = detail.audio.clips.filter((k) => k.recording === c.recording && k.volume !== 0);
      if (!own.length) throw new Error(`${c.recording}'s own sound isn't on the composition to mute.`);
      for (const k of own) await call("edit_audio_clip", { name: made.name, id: k.id, volume: 0 });
    }
    // Each lapel as the part of it that lies in the composition: put on as a voice from 0 s, moved to its place on a track after the voice track's.
    const tEnd = plan[plan.length - 1]!.cut;
    let track = 1;
    for (const l of lapels) {
      const seconds = l.entry.seconds ?? 0;
      const lo = Math.max(l.offset_s, t0);
      const hi = Math.min(l.offset_s + seconds, tEnd);
      if (!l.entry.voice || !(seconds > 0)) skipped.push({ recording: l.recording, why: "it has no sound to play" });
      else if (hi - lo <= 0.05) skipped.push({ recording: l.recording, why: `it plays ${r3(l.offset_s)} to ${r3(l.offset_s + seconds)} s of the reference, outside the composition's ${r3(t0)} to ${r3(tEnd)} s` });
      else {
        track++;
        for (const piece of piecesOf(l, lo, hi)) {
          const detail = (await call("add_recording", { name: made.name, recording: l.recording, span: spanOf(l, piece.from, piece.to) })) as Detail;
          const placed = detail.audio.clips.filter((k) => k.recording === l.recording).pop();
          if (!placed) throw new Error(`${l.recording}'s sound isn't on the composition to place.`);
          await call("edit_audio_clip", { name: made.name, id: placed.id, start: r3(piece.from - t0), track, ...(piece.volume < 1 ? { volume: piece.volume } : {}) });
        }
        await call("edit_audio_track", { name: made.name, n: track, label: l.recording.split("/").pop()!.replace(/\.[^.]*$/, "") });
        if (lo - l.offset_s > 0.05) trimmed.push({ recording: l.recording, why: `its first ${r3(lo - l.offset_s)} s come before the composition starts` });
        if (l.offset_s + seconds - hi > 0.05) trimmed.push({ recording: l.recording, why: `its last ${r3(l.offset_s + seconds - hi)} s run past the composition's end` });
      }
    }
    made.skipped = skipped;
    made.trimmed = trimmed;
  },
  outputs: (_answer, inputs) => {
    const made = stacking.get(inputs)!;
    return { composition: { kind: "composition", id: made.name, data: { recording: made.reference, clips: made.clips, ...(made.skipped?.length ? { skipped: made.skipped } : {}), ...(made.trimmed?.length ? { trimmed: made.trimmed } : {}) } } };
  },
};

export default stack;
