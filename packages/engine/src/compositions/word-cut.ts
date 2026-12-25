import path from "node:path";
import type { CompositionDetail, CompositionShot, Transcript, WordCut } from "@homestudio/contract/api";
import { placedLeaves } from "@homestudio/contract/scenes";
import { soundPlay } from "@homestudio/contract/sound";
import { slug } from "../experiments";
import { dropOwnWordPins } from "./anchors";
import { quietMiddle, relinkUnderIn, tagVoice, type VoicePiece, voiceCutIn, voiceOf } from "./audio";
import { rangeIn } from "./range";
import { readTranscript } from "./transcript";
import { CompositionError, type CompositionFolders, r3 } from "./record";
import { TIMELINE_FPS } from "./timeline";

/**
 * Words cut from a voice, and the picture with them (prep-recipes#168, #169). One operation for the owner's
 * text edits and Claude's `cut_words`: the words' seconds are worked out as the voice plays them, and when the
 * voice is a recording's and is in step with a scene of that recording, those seconds are taken out of the cut
 * by `cut_range`'s own code (`rangeIn`): the scene splits into pieces that play the same recording, every sound
 * on every track is cut at the same frame-snapped seconds, and what follows closes up. Nothing is cut or copied:
 * the pieces refer to the recording as the scene did, and every track of the recording, in its own seconds,
 * follows them through where each piece starts in it. Otherwise it is the voice alone (`voiceCutIn`).
 *
 * The voice says whose it is on the clip (`data-hs-recording`, written when the recording is put on). A clip
 * put on before that is adopted in the same change, when its file is named for a recording a scene plays and
 * the two are in step. A recording's voice out of step with its scene is refused (409), since the picture
 * would no longer match the words; `soundOnly` cuts the sound as before. Every run is one change, so one Undo.
 */

/** Seconds of the composition. */
export interface CutSpan {
  start: number;
  end: number;
}

/** What a word cut will do, worked out before anything is written. */
export interface WordCutPlan {
  /** The recording the voice is of, if it is one's and was found: by its clip, or adopted by its file's name. */
  recording: string | null;
  /** The clip didn't say it, and the picture follows: it is written on the family in the same change. */
  adopt: boolean;
  /** The runs of words, as places in the transcript, merged and in order. */
  runs: { first: number; last: number }[];
  /** What each run takes of the voice file, in its own seconds (the recording's, but for a file that is a slice of it: its pieces' `base` is where its 0 is). */
  fileSpans: CutSpan[];
  /** The same where the pieces of the voice play them, snapped to frames, merged, the last first. */
  spans: CutSpan[];
  /** What was said, for the change's name. */
  words: string;
  /** The picture goes with the sound, or the sound alone is cut, or the cut is refused and says why. */
  picture: "follows" | "voice-only" | { refused: string };
}

type Leaf = Pick<CompositionShot, "slot" | "start" | "seconds" | "head" | "rate" | "recording">;

const playOf = (p: VoicePiece) => soundPlay({ ...p, mediaStart: p.from });
const toFrame = (t: number, fps: number) => r3(Math.round(t * fps) / fps);
const bare = (w: string) => w.slice(w.lastIndexOf(":") + 1);

/**
 * The cut planned, pure: the runs' words found (400 for one that isn't there, 409 for one that doesn't play),
 * each run's span of the voice file from the middle of the quiet before its first word to the middle of the quiet
 * after its last (the piece's edge where the neighbour isn't played), those seconds where the pieces play them
 * on the composition's frames, and whether the picture follows. `recording` is what the voice says it is of, with
 * `adopted` when that was only guessed from its file's name: a guess that isn't in step cuts the sound alone.
 */
export function planWordCut(
  transcript: Transcript,
  pieces: readonly VoicePiece[],
  runs: readonly { from: string; to?: string }[],
  leaves: readonly Leaf[],
  voice: { id: string; recording: string | null; adopted: boolean },
  soundOnly: boolean,
  fps = TIMELINE_FPS,
): WordCutPlan {
  const words = transcript.words;
  const plain = pieces.map((p) => ({ ...p, ...playOf(p) }));
  const found = runs.map((r) => {
    const first = words.findIndex((w) => w.id === bare(r.from));
    const last = words.findIndex((w) => w.id === bare(r.to ?? r.from));
    if (first < 0 || last < 0) throw new CompositionError(400, `${transcript.file} has no word "${first < 0 ? r.from : r.to}".`);
    if (last < first) throw new CompositionError(400, "A cut runs from a word to one at or after it.");
    return { first, last };
  });
  // Runs that touch or overlap are one run.
  const merged: { first: number; last: number }[] = [];
  for (const r of [...found].sort((p, q) => p.first - q.first)) {
    const top = merged.at(-1);
    if (top && r.first <= top.last + 1) top.last = Math.max(top.last, r.last);
    else merged.push({ ...r });
  }
  const pieceOf = (i: number) => {
    const mid = (words[i]!.start + words[i]!.end) / 2;
    return plain.find((p) => mid >= p.from && mid < p.to);
  };
  const plays = (i: number) => i >= 0 && i < words.length && !!pieceOf(i);

  const fileSpans: CutSpan[] = [];
  const raw: CutSpan[] = [];
  for (const r of merged) {
    for (const i of [r.first, r.last]) if (!plays(i)) throw new CompositionError(409, `"${words[i]!.text}" doesn't play: it's cut already, or trimmed off.`);
    const head = pieceOf(r.first)!;
    const tail = pieceOf(r.last)!;
    const a = plays(r.first - 1) ? quietMiddle(words[r.first - 1]!.end, words[r.first]!.start, transcript.quiets) : head.from;
    const b = plays(r.last + 1) ? quietMiddle(words[r.last]!.end, words[r.last + 1]!.start, transcript.quiets) : tail.to;
    if (b - a < 0.01) throw new CompositionError(400, "There's nothing to cut there.");
    fileSpans.push({ start: r3(a), end: r3(b) });
    // Where each piece of the voice plays that stretch of its file.
    for (const p of plain) {
      const lo = Math.max(a, p.from);
      const hi = Math.min(b, p.to);
      if (hi - lo > 1e-6) raw.push({ start: p.at(lo), end: p.at(hi) });
    }
  }
  // On frames, the neighbours that meet made one, the last first so each cut leaves the earlier ones where they are.
  const snapped = raw.map((s) => ({ start: toFrame(s.start, fps), end: toFrame(s.end, fps) })).sort((p, q) => p.start - q.start);
  const joined: CutSpan[] = [];
  for (const s of snapped) {
    const top = joined.at(-1);
    if (top && s.start <= top.end + 0.5 / fps) top.end = Math.max(top.end, s.end);
    else joined.push({ ...s });
  }
  const spans = joined.filter((s) => s.end - s.start >= 1 / fps - 1e-6).reverse();
  const said = merged.map((r) => words.slice(r.first, r.last + 1).map((w) => w.text).join(" ")).join(" … ");
  const text = said.length > 80 ? `${said.slice(0, 79)}…` : said;
  const plan = { recording: voice.recording, adopt: false, runs: merged, fileSpans, spans, words: text };

  if (soundOnly || !voice.recording) return { ...plan, recording: soundOnly ? voice.recording : null, picture: "voice-only" };
  if (spans.length === 0) throw new CompositionError(400, "There's nothing to cut there.");
  const refusal = outOfStep(spans, pieces, leaves, voice.recording, voice.id, fps);
  if (refusal === null) return { ...plan, adopt: voice.adopted, picture: "follows" };
  return { ...plan, picture: voice.adopted ? "voice-only" : { refused: refusal } };
}

/**
 * Why the spans aren't in step with the picture, or null when each one lies over scenes of the recording that
 * play it at the voice's speed, from where the voice plays it (half a frame allowed). Pure.
 */
function outOfStep(spans: readonly CutSpan[], pieces: readonly VoicePiece[], leaves: readonly Leaf[], recording: string, id: string, fps: number): string | null {
  for (const s of spans) {
    let covered = 0;
    for (const leaf of leaves) {
      const l0 = Math.max(s.start, leaf.start);
      const l1 = Math.min(s.end, leaf.start + leaf.seconds);
      if (l1 - l0 < 1e-6) continue;
      if (leaf.recording !== recording) return `${leaf.slot} plays ${leaf.recording ?? "something else"}, not ${recording}, where those words are.`;
      const rate = leaf.rate || 1;
      for (const p of pieces) {
        const t0 = Math.max(l0, p.start);
        const t1 = Math.min(l1, p.start + p.duration);
        if (t1 - t0 < 1e-6) continue;
        const heard = playOf(p).rate;
        if (Math.abs(rate - heard) > 1e-6) return `${leaf.slot} plays ${recording} at ${rate}× and its voice at ${heard}×.`;
        const off = leaf.start - leaf.head / rate - (p.start - (p.from + (p.base ?? 0)) / rate);
        if (Math.abs(off) > 0.5 / fps + 1e-6) return `${id}'s voice is out of step with ${leaf.slot} by ${r3(Math.abs(off))} s.`;
        covered += t1 - t0;
      }
    }
    if (covered < s.end - s.start - 1e-3) return `${recording}'s scene doesn't play all of ${r3(s.start)}–${r3(s.end)} s, where those words are.`;
  }
  return null;
}

/** A recording's file stem as its voice is named (`devlog/Set GP.mp4` is `set-gp`, what `addRecording` keeps its voice under, `-2` and the like aside). */
const stemOf = (recording: string) => slug(path.basename(recording, path.extname(recording)));

/** The recording a voice file of a composition is named for among the scenes that play recordings, when its clip doesn't say. */
export function recordingNamedFor(file: string, leaves: readonly Leaf[]): string | null {
  const whole = slug(path.basename(file, path.extname(file)));
  const stem = whole.replace(/-\d+$/, "");
  const named = [...new Set(leaves.flatMap((l) => (l.recording ? [l.recording] : [])))].filter((r) => stemOf(r) === whole || stemOf(r) === stem);
  return named.length === 1 ? named[0]! : null;
}

/**
 * Words cut from a voice clip (`cut.from` to `cut.to`, and every run of `cut.runs`), the picture with them
 * where the voice is a recording's in step with its scene (see the top of this file), as one change. `soundOnly`
 * cuts the sound alone. A recording's voice out of step with its scene is refused, 409, unless `soundOnly`.
 */
export function cutWords(io: CompositionFolders, name: string, id: string, cut: WordCut): Promise<CompositionDetail> {
  return io.one(name, async () => {
    const voice = await voiceOf(io, name, id);
    const transcript = await readTranscript(io, name, voice.file);
    if (!transcript) throw new CompositionError(409, `${id}'s file has no words yet to cut.`);
    const runs = [...(cut.from ? [{ from: cut.from, ...(cut.to ? { to: cut.to } : {}) }] : []), ...(cut.runs ?? [])];
    if (runs.length === 0) throw new CompositionError(400, "A cut says the words: `from` (and `to`), or `runs`.");
    const soundOnly = cut.soundOnly === true;
    const leaves = soundOnly ? [] : placedLeaves((await io.read(name)).shotsInOrder);
    const named = voice.recording ?? (soundOnly ? null : recordingNamedFor(voice.file, leaves));
    const plan = planWordCut(transcript, voice.pieces, runs, leaves, { id, recording: named, adopted: voice.recording === null }, soundOnly);
    if (typeof plan.picture === "object") throw new CompositionError(409, `${plan.picture.refused} Put them in step again, or cut the sound alone (\`soundOnly\`).`);

    if (plan.picture === "voice-only") {
      // Each run in the clip's own seconds, the later first; what each does is in what the clip plays now.
      for (const r of [...plan.runs].reverse()) await voiceCutIn(io, name, id, r.first, r.last);
      await relinkUnderIn(io, name, placedLeaves((await io.read(name)).shotsInOrder));
      await dropOwnWordPins(io, name);
      return io.editRead(name, `Composition: ${name}, "${plan.words}" cut from ${id}${soundOnly && plan.recording ? " (sound only)" : ""}`);
    }
    // The picture follows. A cut that takes every scene away leaves nothing: refused before anything is written.
    const total = leaves.reduce((m, s) => Math.max(m, s.start + s.seconds), 0);
    if (plan.spans.reduce((sum, s) => sum + (s.end - s.start), 0) >= total - 1e-6) throw new CompositionError(409, "That cut covers every scene; a composition keeps at least one.");
    if (plan.adopt) await tagVoice(io, name, voice.pieces.map((p) => p.id), plan.recording!);
    // The first first, so the pieces a scene is cut into are named in the order they play: each span is where it was less what the ones before it took out.
    let closed = 0;
    for (const s of [...plan.spans].reverse()) {
      await rangeIn(io, name, s.start - closed, s.end - closed);
      closed += s.end - s.start;
    }
    return io.editRead(name, `Composition: ${name}, "${plan.words}" cut from ${stemOf(plan.recording!)} (picture and sound)`);
  });
}
