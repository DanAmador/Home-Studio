import { readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Transcript } from "@homestudio/contract/api";
import type { PrepRecipe } from "@homestudio/contract/prep";
import { transcriptOf, type Transcriber } from "../compositions/transcript";
import { decodeTimeout, type Info, kindOfName, peaksOfRecording, probeFile, probeTimeout } from "../library";
import { execTimed, TimedOut, wav16kArgs } from "../media";
import { programFile } from "../program-root";
import { DEFAULT_PREP_ID } from "./recipes";
import { canonical, type PrepBuiltin } from "./runner";

/**
 * The engine functions the built-in prep modules in `packages/prep-modules/` name (`run.builtin`; prep-recipes#158):
 * probe, audio, peaks and words, the steps the library took on arrival before it had preps. Each is a module's run
 * without the process: the same request, the same lines. They are here and not commands because they need what the
 * engine is handed (its ffmpeg, its Transcriber, which a test can replace), and they write the same sidecars as before.
 */

/** The prep modules HomeStudio ships, wherever the engine's config was found. */
export const BUILTIN_MODULES = programFile("prepModules");

/** What a recording gets when its folder names no prep: what it is, its sound for the models, its waveform and its words. */
export const DEFAULT_PREP: PrepRecipe = {
  id: DEFAULT_PREP_ID,
  name: "Default",
  about: "What every recording gets when its folder names no prep: what it is (probe), its sound as 16 kHz mono for the models (audio), its waveform (peaks) and its words (words).",
  steps: [
    { id: "probe", capability: "probe" },
    { id: "audio", capability: "audio" },
    { id: "peaks", capability: "peaks" },
    { id: "words", capability: "words" },
  ],
};

export interface LibraryBuiltins {
  ffmpeg: string;
  ffprobe: string;
  /** `<store>/library`: a recording whose bytes are outside it is linked. */
  root: string;
  transcriber: Transcriber;
  /** How long the audio step's ffmpeg may run for a recording of this many seconds; the library's decode limit unless a test says less. */
  decodeTimeout?: (seconds: number | null) => number;
}

export function libraryBuiltins(o: LibraryBuiltins): Record<string, PrepBuiltin> {
  return {
    // The sidecar's `linked` and `addedAt` are the library's, not the file's: they are kept as they were.
    probe: async (request, line) => {
      const real = request.recording.real;
      const kind = kindOfName(request.recording.path) ?? request.recording.kind;
      const kept = await readFile(request.outputs.info!.replace(/\.part$/, ""), "utf8").then((t) => JSON.parse(t) as Partial<Info>, () => null);
      const probed = await probeFile(o.ffprobe, real, kind, probeTimeout(!real.startsWith(o.root + path.sep)));
      const info: Info = { ...probed, linked: kept?.linked ?? (real.startsWith(o.root + path.sep) ? null : real), addedAt: kept?.addedAt ?? new Date((await stat(real)).mtimeMs).toISOString() };
      await writeFile(request.outputs.info!, JSON.stringify(info, null, 1));
      line({ done: {} });
    },
    // Sample 0 is the file's own time 0, as `decode` has it: a camera's sound that starts after its picture is padded with silence up to where it starts, so its words and speakers sit at the picture's time (a stack places pictures).
    audio: async (request, line, signal) => {
      line({ progress: { phase: "extracting" } });
      try {
        await execTimed(o.ffmpeg, wav16kArgs(request.recording.real, request.outputs["pcm-16k-mono"]!), (o.decodeTimeout ?? decodeTimeout)(request.recording.seconds), { signal });
      } catch (error) {
        if (error instanceof TimedOut) throw new Error(`ffmpeg didn't finish cutting ${request.recording.path}'s sound in time.`);
        throw new Error(`ffmpeg couldn't cut ${request.recording.path}'s sound: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`);
      }
      line({ done: {} });
    },
    peaks: async (request, line) => {
      await writeFile(request.outputs.peaks!, JSON.stringify(await peaksOfRecording(o.ffmpeg, request.recording.path, request.recording.real)));
      line({ done: {} });
    },
    // A long recording is heard in pieces (the transcriber's), so progress is how many are heard.
    words: async (request, line, signal) => {
      line({ progress: { phase: "hearing", fraction: 0 } });
      const made = await transcriptOf(o.transcriber, o.ffmpeg, request.inputs.audio!.file, request.recording.path, { signal, progress: (fraction) => line({ progress: { phase: "hearing", fraction } }) });
      // Words that came out as they were keep when they were first made, so the sidecar's bytes and hash are the same and every step after it stays a hit.
      const kept = await readFile(request.outputs.transcript!.replace(/\.part$/, ""), "utf8").then((t) => JSON.parse(t) as Transcript, () => null);
      if (kept && canonical({ ...kept, madeAt: null }) === canonical({ ...made, madeAt: null })) made.madeAt = kept.madeAt;
      await writeFile(request.outputs.transcript!, JSON.stringify(made, null, 1));
      // What the two models disagreed on (516), for the prep's record.
      const gaps = made.disputes?.filter((d) => d.kind === "gap").length ?? 0;
      // The stretches of speech with no word, heard again on the leveled sound (516), each with what it gave.
      const silent = (made.gaps ?? []).map((g) => `${g.from}-${g.to} s${g.stretched ? ` (stretched "${g.stretched}")` : ""}: ${g.heard ? `"${g.heard}"` : "nothing"}`);
      const heardAgain = made.gaps ? [`${made.gaps.length} stretches of speech with no word heard again on the leveled sound, ${made.gaps.filter((g) => g.heard).length} gave words`, ...silent] : [];
      line({ done: made.disputes || made.gaps ? { notes: [...(made.disputes ? [`${made.words.length} words by ${made.model}; ${made.disputes.length} disputes (${made.disputes.length - gaps} splits, ${gaps} gaps)${made.reheard ? `; ${made.reheard.stretches} stretches heard again by Whisper, ${made.reheard.took} took its words` : ""}`] : []), ...heardAgain] } : {} });
    },
  };
}
