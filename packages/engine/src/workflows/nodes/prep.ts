import type { CallTool, Inputs, Ref, StepDef } from "../nodes";
import type { TracksBrief } from "../../tracks/tools";




import { given, one, port, r3, schema, text } from "./shared";

/** A prep item's arguments, by its inputs, so `before` can add what the room recorders heard to them (two-new-shows 424). */
const prepping = new WeakMap<Inputs, Record<string, unknown>>();

/** The step of the shipped recipes that hears laughter, and the saved query of its spans that their sections step reads. */
const ROOM_STEP = "laughter";

const ROOM_QUERY = "laughs";

/** How often a room recorder's prep is looked at while it runs, and for how long at most. */
const ROOM_POLL_MS = 2000;

const ROOM_WAIT_MS = 60 * 60 * 1000;

/**
 * The laughter a stack's room recorders heard, in its reference's seconds (two-new-shows 424): the stage mic barely hears the audience. A
 * room recorder is a clip with no picture that Sync read quieter than the reference (as Stack plays it). Each is prepped for its
 * `laughter` step alone, by the same recipe, and waited for; its `laughs` are placed on the reference through its offset and drift. A
 * recorder whose prep or query fails gives none, so the reference's own laughs stay the rule (two-new-shows 423).
 */
export async function roomLaughter(stack: Ref, recipe: string | undefined, call: CallTool, pollMs = ROOM_POLL_MS): Promise<{ start: number; end: number }[]> {
  const clips = Array.isArray(stack.data?.clips) ? (stack.data.clips as { recording: string; offset_s: number; drift_ppm?: number; level_db?: number }[]) : [];
  const quiet = clips.filter((c) => c.recording !== stack.data?.recording && typeof c.level_db === "number" && c.level_db < 0);
  if (quiet.length === 0) return [];
  const listed = (await call("library", {})) as { folders: { recordings: { path: string; kind: string }[] }[] };
  const pictures = new Set(listed.folders.flatMap((f) => f.recordings).filter((r) => r.kind === "video").map((r) => r.path));
  const out: { start: number; end: number }[] = [];
  for (const c of quiet.filter((k) => !pictures.has(k.recording))) {
    try {
      const [folder, ...file] = c.recording.split("/");
      await call("prep", { folder, file: file.join("/"), ...(recipe ? { recipe } : {}), steps: [ROOM_STEP] });
      // ponytail: a node has no way to wait on a job it didn't answer, so the prep is read every 2 s until its step has ended (an hour at most).
      for (let waited = 0; ; waited += pollMs) {
        const { prep } = (await call("recording_tracks", { recording: c.recording })) as { prep: { steps: { id: string; state: string }[] } | null };
        const state = prep?.steps.find((x) => x.id === ROOM_STEP)?.state;
        if (state !== "queued" && state !== "running") break;
        if (waited >= ROOM_WAIT_MS) throw new Error(`${c.recording}'s prep is still running.`);
        await new Promise((r) => setTimeout(r, pollMs));
      }
      type Found = { spans: { start: number; end: number }[]; truncated?: true };
      let found = (await call("track_query", { recording: c.recording, handle: ROOM_QUERY })) as Found;
      // ponytail: the tool answers 300 spans at most; past that, only the longer laughs are read (what ends a moment), at 2, 4 then 8 s.
      for (let seconds = 2; found.truncated && seconds <= 8; seconds *= 2) found = (await call("track_query", { recording: c.recording, query: { op: "minLength", seconds, of: { op: "ref", handle: ROOM_QUERY } } })) as Found;
      const k = 1 + (c.drift_ppm ?? 0) * 1e-6;
      for (const x of found.spans) out.push({ start: r3(c.offset_s + x.start * k), end: r3(c.offset_s + x.end * k) });
    } catch {
      // This recorder gives none: the reference's own laughs end its moments.
    }
  }
  return out.filter((x) => x.end > 0).sort((a, b) => a.start - b.start);
}

const prep: StepDef = {
  id: "prep",
  name: "Analyse footage",
  summary: "Learns a recording's words, sounds, speakers and picture.",
  stage: "read",
  shows: "tracks",
  version: "1.5.1",
  about:
    "Learns a recording's words, sounds, speakers and picture. Learns what is in a recording: its words, sounds, speakers, picture and bits, by the folder's prep recipe. Cached by what each step read. Given the stack the recording is the reference of, each room recorder on it (a sound quieter than the reference) is prepped for the audience's sounds too, and what it heard, placed on the reference by its sync offset, ends each section with what the reference heard.",
  takes: [port("recording", "recording", "A library recording, `<folder>/<file>`."), { ...port("composition", "composition", "The stack from Stack the recording is the reference of: what its room recorders heard of the audience ends the sections too. Left out, what the recording heard alone."), optional: true }],
  makes: [port("tracks", "tracks", "What the prep learned of it."), port("bits", "bit", "Every bit of the recording, in time order.", true)],
  params: schema({
    recipe: { type: "string", description: "A prep's id, from the library's folder; the folder's own when left out." },
    cast: { type: "string", description: "Who is in the recording, by role, as \"moderator: Ana; speakers: Ben, Cleo\": the recipe's `bits` step spells each name as it says. Left open, it is asked at Run; a run may leave it out." },
  }),
  lane: "analyser",
  tool: "prep",
  cache: true,
  family: "analyse",
  args: (inputs, params) => {
    const [folder, ...file] = one(inputs, "recording").id.split("/");
    // ponytail: the cast goes to the recipe's step named "bits" (the stand-up preset's); a recipe without one refuses it. A run with none leaves the recording's last cast in its prep record.
    const args: Record<string, unknown> = { folder, file: file.join("/"), ...given(params, ["recipe"]), ...(text(params.cast) ? { params: { bits: { cast: params.cast } } } : {}) };
    prepping.set(inputs, args);
    return args;
  },
  // The room recorders' laughter goes to the same "bits" step, as `moreSpans` (two-new-shows 424).
  before: async (inputs, params, call) => {
    const args = prepping.get(inputs);
    if (!args || !inputs.composition) return;
    const more = await roomLaughter(one(inputs, "composition"), text(params.recipe), call);
    if (more.length === 0) return;
    const steps = (args.params ?? {}) as Record<string, Record<string, unknown>>;
    args.params = { ...steps, bits: { ...steps.bits, moreSpans: more } };
  },
  // The recording's prep record (its recipe and each step's state) joins the cache key (359): a recording prepped by another recipe is not a hit.
  reads: async (inputs, _params, call) => {
    const { prep } = (await call("recording_tracks", { recording: one(inputs, "recording").id })) as { prep: { recipe: string; steps: { id: string; state: string }[] } | null };
    return prep ? { recipe: prep.recipe, steps: prep.steps.map((s) => [s.id, s.state]) } : null;
  },
  // The bits are read from the tracks once the job is done (its answer is a job, or the recording when nothing needed to run).
  outputs: async (_answer, inputs, call) => {
    const recording = one(inputs, "recording").id;
    const brief = (await call("recording_tracks", { recording })) as TracksBrief;
    const track = brief.tracks.find((t) => t.segments && t.made.startsWith("sections:"));
    const bits = (track?.segments ?? []).map((s): Ref => ({ kind: "bit", id: s.id, data: { recording, track: track!.id, title: s.title ?? s.id, from: s.start, to: s.end, ...(s.standsAlone !== undefined ? { standsAlone: s.standsAlone } : {}), ...(s.performer !== undefined ? { performer: s.performer } : {}) } }));
    if (bits.length === 0 && brief.prep?.steps.some((s) => s.capability === "words" && s.state === "unavailable")) throw new Error(`HomeStudio needs a one-time download to hear the words in ${recording}. Press Download at the top of the page, then run this again.`);
    // A prep that made no bits fails with what it found (706), not an empty list the steps below pass on.
    if (bits.length === 0 && brief.prep?.steps.some((s) => s.capability === "sections" && s.state !== "unavailable" && s.state !== "skipped")) {
      const words = brief.tracks.find((t) => t.kind === "words");
      throw new Error(words ? `${recording} was analysed and no sections were found in its ${Math.round(brief.seconds)} s${words.summary ? ` (${words.summary})` : ""}.` : `${recording} has no words, so no sections were found: it has no speech, or this machine can't transcribe it.`);
    }
    return { tracks: { kind: "tracks", id: recording }, bits };
  },
};

export default prep;
