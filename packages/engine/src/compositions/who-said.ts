import { startProgram } from "../processes";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { placedLeaves } from "@homestudio/contract/scenes";
import type { Segment } from "@homestudio/contract/tracks";
import { BUILTIN_MODULES } from "../prep/builtins";
import { stopTree } from "../processes";
import { modelsDir } from "../prep/runner";
import { META } from "../tracks/body";
import { FACES_TRACK, heardOf, tracksOf, voiceOf, WHO_SAID_TRACK, writeRegions, writeSegments } from "./plan-shots";
import { CompositionError, type CompositionFolders, r3 } from "./record";

/**
 * Who said each word (two-new-shows 443): for each scene of a picture with people over a stretch of a composition, the words of
 * its voice (the composition's voice clip, synced through the composition, else its own) each get the picture's person who said
 * them, from three signals and the conversation: each face scored by Light-ASD against the voice's own sound, how like each
 * person's voice it sounds (voices learned over the whole recording from the stretches the face model is sure of, clustered, so
 * a voice is a person wherever they stand), and the diarization label it falls in; joined over the words with a cost for a
 * change of speaker (cheap at a sentence's end or a pause, dear mid-sentence), the unsure lines decided by the agent from the
 * transcript. The work is the who-said module's (packages/prep-modules/who-said); this writes its answer as the voice
 * recording's `who-said` track, one segment a word (label the person, attrs the word, how sure, which signals voted), which
 * plan-shots reads.
 */

export interface WhoSaidOptions {
  /** Seconds of the voice ([from, to]) whose sure stretches are kept out of learning the voices: a check's own stretch. */
  holdOut?: [number, number];
  /** The language the agent reads the words in ("German"); unsaid, it isn't told. */
  language?: string;
  /** The agent's model in place of the engine's. */
  model?: string;
  /** How alike two clusters of stretches must sound to be one voice (mean cosine): 0.5. */
  join?: number;
}

/** What the step runs with: the agent's command and env, the cache it keeps models' work in, ffmpeg. */
export interface WhoSaidTools {
  agent: string[] | null;
  agentEnv?: Record<string, string>;
  cacheDir: string;
  ffmpeg: string;
  ffprobe: string;
}

export interface WhoSaidAnswer {
  scenes: { slot: string; voice: string; picture: string; words: number; people: Record<string, number>; unsure: number; notes: string[] }[];
}

const MODULE = path.join(BUILTIN_MODULES, "who-said");
/** How often the who-said module looks for faces, a second (its `sampleFps` default). */
const FACE_FPS = 10;
const VERSION = "1.0.0";

/**
 * How long the who-said module may run on a window of `seconds`: 20 minutes and three times the window (faces at 10 a second,
 * Light-ASD, the voices and the agent's calls). ponytail: a guess with room, not measured; a run past it is stopped and says so.
 */
const whoSaidTimeout = (seconds: number): number => 20 * 60_000 + Math.max(0, seconds) * 3000;

/**
 * Runs the who-said module on `request`, its progress lines dropped; answers its `done` notes or throws its failure. No window on
 * Windows; past `timeoutMs` it is stopped with everything it started (its ffmpeg, its Python), as its own process group.
 */
function runModule(request: unknown, env: Record<string, string>, timeoutMs: number): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const child = startProgram(process.execPath, [path.join(MODULE, "run.mjs")], { stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, ...env } });
    let out = "";
    let err = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      stopTree(child, { group: true });
    }, timeoutMs);
    child.stdout.on("data", (c) => (out += c));
    child.stderr.on("data", (c) => (err = (err + c).slice(-2000)));
    child.stdin.on("error", () => undefined);
    child.stdin.end(JSON.stringify(request));
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", () => {
      clearTimeout(timer);
      if (timedOut) return reject(new Error(`who-said ran past its limit of ${Math.round(timeoutMs / 1000)} s and was stopped.`));
      const lines = out.split("\n").filter((l) => l.startsWith("{")).map((l) => JSON.parse(l) as { done?: { notes?: string[] }; failed?: { message: string } });
      const done = lines.find((l) => l.done);
      const failed = lines.find((l) => l.failed);
      if (done) resolve(done.done!.notes ?? []);
      else reject(new Error(`who-said: ${failed?.failed?.message ?? (err.trim() || "stopped with no answer")}`));
    });
  });
}

/** A recording's file on disk: its linked original, else the library's copy. */
async function fileOf(io: CompositionFolders, rec: string): Promise<string> {
  return (await io.refRoots.linked?.(rec)) ?? path.join(io.refRoots.library(), rec);
}

/**
 * Finds who said each word of every scene of a recording with people that plays in `from`..`to` (seconds of the composition;
 * all of it when unsaid), and writes it as the voice recording's `who-said` track there. Refused (409) where no scene has
 * people and words.
 */
export function whoSaidIn(io: CompositionFolders, name: string, span: { from?: number; to?: number }, opts: WhoSaidOptions, tools: WhoSaidTools): Promise<WhoSaidAnswer> {
  return io.one(name, async () => {
    const detail = await io.read(name);
    const end = detail.seconds ?? Infinity;
    const from = Math.max(0, span.from ?? 0);
    const to = Math.min(end, span.to ?? end);
    if (!(to > from)) throw new CompositionError(400, "from must come before to, inside the composition.");
    const out: WhoSaidAnswer["scenes"] = [];
    for (const scene of placedLeaves(detail.shotsInOrder)) {
      if (!scene.recording) continue;
      const a = Math.max(from, scene.start);
      const b = Math.min(to, scene.start + scene.seconds);
      if (!(b > a)) continue;
      const rate = scene.rate > 0 ? scene.rate : 1;
      // ponytail: a voice played faster or slower than its picture isn't one offset; such a scene is passed over.
      if (Math.abs(rate - 1) > 1e-6) continue;
      const window = { from: scene.head + (a - scene.start), to: scene.head + (b - scene.start) };
      const { recording: voice, toPicture } = voiceOf(detail, scene);
      const offset = toPicture(0);
      const [seen, heard] = await Promise.all([tracksOf(io, scene.recording).catch(() => null), heardOf(io, voice).catch(() => null)]);
      const regions = seen?.tracks.find((t) => t.kind === "regions");
      const speaking = seen?.tracks.find((t) => t.kind === "segments" && t.made?.capability === "speaking");
      const words = heard?.tracks.find((t) => t.kind === "words");
      const speakers = heard?.tracks.find((t) => t.kind === "segments" && t.made?.capability === "speakers");
      if (!regions || words?.kind !== "words" || !words.transcript.words.length) continue;
      const meta = (rec: string) => path.join(io.refRoots.library(), rec.split("/")[0]!, META);
      const scratch = await mkdtemp(path.join(tools.cacheDir, "who-said-"));
      try {
        await writeFile(path.join(scratch, "words.json"), JSON.stringify(words.transcript.words.map((w) => ({ id: w.id, text: w.text, start: w.start, end: w.end }))));
        await writeFile(path.join(scratch, "speakers.json"), JSON.stringify(speakers?.kind === "segments" ? speakers.segments.map((s) => ({ label: s.label, start: s.start, end: s.end })) : []));
        const answer = path.join(scratch, "out.json");
        const request = {
          picture: {
            video: await fileOf(io, scene.recording),
            regions: path.join(meta(scene.recording), regions.file),
            ...(speaking ? { speaking: path.join(meta(scene.recording), speaking.file) } : {}),
            from: window.from,
            to: window.to,
          },
          voice: { audio: await fileOf(io, voice), words: path.join(scratch, "words.json"), speakers: path.join(scratch, "speakers.json") },
          offset,
          params: { ...opts },
          out: answer,
          facesOut: path.join(scratch, "faces.jsonl"),
          cache: path.join(tools.cacheDir, "prep", "_modules", `who-said@${VERSION}`),
          models: modelsDir(tools.cacheDir),
          scratch: path.join(scratch, "work"),
          tools: { ffmpeg: tools.ffmpeg, ffprobe: tools.ffprobe, agent: tools.agent },
        };
        await mkdir(request.scratch, { recursive: true });
        const notes = await runModule(request, tools.agentEnv ?? {}, whoSaidTimeout(window.to - window.from));
        const made = JSON.parse(await readFile(answer, "utf8")) as { segments: Segment[]; words: { confidence: number }[] };
        const voiceWindow = { from: window.from - offset, to: window.to - offset };
        const labels = [...new Set(made.segments.map((s) => s.label))].sort();
        await writeSegments(io, voice, { id: WHO_SAID_TRACK, labels, module: "who-said", implementation: "HomeStudio who-said (Light-ASD, TitaNet, the agent)", version: VERSION }, voiceWindow, made.segments, { picture: scene.recording, offset: r3(offset), ...opts });
        // The faces it found, kept as the picture's faces track (446): Plan shots and Follow speakers frame a person from their face.
        const found = await readFile(request.facesOut, "utf8").catch(() => null);
        if (found && regions.kind === "regions") {
          const { fps, width, height } = regions.data;
          const rows = found
            .split("\n")
            .filter((l) => l.startsWith("{"))
            .map((l) => JSON.parse(l) as { t: number; faces?: Record<string, number[]> })
            .map((l) => ({ frame: Math.round(l.t * fps), regions: Object.fromEntries(Object.entries(l.faces ?? {}).map(([p, b]) => [p, b.slice(0, 4).map((v) => Math.round(v * 10) / 10)])) }))
            .filter((r) => Object.keys(r.regions).length > 0);
          await writeRegions(io, scene.recording, { id: FACES_TRACK, labels: [], module: "who-said", implementation: "HomeStudio who-said (Apple Vision faces)", version: VERSION, fps, sampleFps: FACE_FPS, width, height }, window, rows, { sampleFps: FACE_FPS });
        }
        const people: Record<string, number> = {};
        for (const s of made.segments) people[s.label] = (people[s.label] ?? 0) + 1;
        out.push({ slot: scene.slot, voice, picture: scene.recording, words: made.segments.length, people, unsure: made.segments.filter((s) => Number(s.attrs?.confidence) < 0.75).length, notes });
      } finally {
        await rm(scratch, { recursive: true, force: true });
      }
    }
    if (out.length === 0) throw new CompositionError(409, `Nobody to hear in "${name}" there: no scene in ${r3(from)}–${r3(to)} s has a people track and words. Prep the recording's people and words first.`);
    return { scenes: out };
  });
}
