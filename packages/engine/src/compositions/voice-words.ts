import { placedLeaves } from "@homestudio/contract/scenes";
import { heardOf, tracksOf, voiceOf } from "./plan-shots";
import { CompositionError, type CompositionFolders, r3 } from "./record";

/**
 * A composition's voice words over a stretch of it (inspects-runs 460), read only: per scene that plays a recording, the words of
 * its voice (the composition's voice clip over it, else the recording's own) whose time falls in the stretch, in the voice
 * recording's seconds, as the transcriber placed them or, `heard`, as the captions and the camera read them, each first word moved
 * to where its voice is heard (445; `was` the transcriber's times where it moved). `shift` and, for a scene at another speed,
 * `rate` turn a voice second into the composition's: `shift + second / rate`. Nothing is written but the onsets the camera would make on its first read anyway.
 */

export interface VoiceWord {
  id: string;
  text: string;
  start: number;
  end: number;
  /** The transcriber's times, where `heard` moved the word. */
  was?: [number, number];
}

export interface VoiceWordsScene {
  slot: string;
  /** The voice recording, `<folder>/<file>`. */
  recording: string;
  /** The stretch, in the voice recording's seconds. */
  from: number;
  to: number;
  /** Add to a voice second (divided by `rate`, when there is one) for the composition's second. */
  shift: number;
  /** How many voice seconds play in one of the composition, when not 1. */
  rate?: number;
  words: VoiceWord[];
}

export interface VoiceWordsAnswer {
  heard: boolean;
  scenes: VoiceWordsScene[];
}

export async function voiceWordsIn(io: CompositionFolders, name: string, span: { from?: number; to?: number }, heard: boolean): Promise<VoiceWordsAnswer> {
  const detail = await io.read(name);
  const end = detail.seconds ?? Infinity;
  const from = Math.max(0, span.from ?? 0);
  const to = Math.min(end, span.to ?? end);
  if (!(to > from)) throw new CompositionError(400, "from must come before to, inside the composition.");
  const scenes: VoiceWordsScene[] = [];
  for (const scene of placedLeaves(detail.shotsInOrder)) {
    if (!scene.recording) continue;
    const a = Math.max(from, scene.start);
    const b = Math.min(to, scene.start + scene.seconds);
    if (!(b > a)) continue;
    const { recording: voice, toPicture } = voiceOf(detail, scene);
    // A voice second → the picture's second → the composition's: a straight line, so two of them give it.
    const inShow = (t: number) => (toPicture(t) - scene.head) / (scene.rate > 0 ? scene.rate : 1) + scene.start;
    const shift = inShow(0);
    const rate = r3(1 / (inShow(1) - shift));
    const window = { from: (a - shift) * rate, to: (b - shift) * rate };
    const read = heard ? await heardOf(io, voice).catch(() => null) : await tracksOf(io, voice).catch(() => null);
    const track = read?.tracks.find((t) => t.kind === "words");
    if (track?.kind !== "words") continue;
    const raw = heard ? (await tracksOf(io, voice).catch(() => null))?.tracks.find((t) => t.kind === "words") : null;
    const before = new Map(raw?.kind === "words" ? raw.transcript.words.map((w) => [w.id, w] as const) : []);
    const words = track.transcript.words
      .filter((w) => w.end > window.from && w.start < window.to)
      .map((w): VoiceWord => {
        const was = before.get(w.id);
        const moved = was && (Math.abs(was.start - w.start) > 0.0005 || Math.abs(was.end - w.end) > 0.0005);
        return { id: w.id, text: w.text, start: r3(w.start), end: r3(w.end), ...(moved ? { was: [r3(was.start), r3(was.end)] as [number, number] } : {}) };
      });
    scenes.push({ slot: scene.slot, recording: voice, from: r3(window.from), to: r3(window.to), shift: r3(shift), ...(rate !== 1 ? { rate } : {}), words });
  }
  if (scenes.length === 0) throw new CompositionError(409, `Nothing in "${name}" between ${r3(from)} and ${r3(to)} s plays a recording with words.`);
  return { heard, scenes };
}
