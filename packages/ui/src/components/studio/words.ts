import { useCallback, useMemo } from "react";
import { useQueries, type UseQueryResult } from "@tanstack/react-query";
import type { AnchorState, CompositionDetail, ScriptMoment, Transcript, WordCut } from "@homestudio/contract/api";
import { isGoneWord, placedLeaves } from "@homestudio/contract/scenes";
import { soundPlay } from "@homestudio/contract/sound";
import { api, retryReach } from "@/lib/api";

/**
 * A composition's voice words on its timeline (HomeStudio#106): every word a voice clip plays, in
 * seconds of the composition, named `<clip>:w<n>` as anchors name them. Their edges are snap points; a
 * scene's start or a text's ends are held to one from the right-click menu, a camera keyframe by letting go on one.
 */

export interface VoiceWord {
  /** `<clip>:w<n>`, by the clip its words are named by (the one a cut piece was cut from). */
  word: string;
  /** As corrected, if it was. */
  text: string;
  /** In seconds of the composition. */
  start: number;
  end: number;
  /** The clip (or piece of a cut) that plays it, its file, and the word's id and times in that file (HomeStudio#73). */
  clip: string;
  file: string;
  id: string;
  fileStart: number;
  fileEnd: number;
  /** What Parakeet heard, when it's corrected. */
  heard?: string;
  retimed?: boolean;
}

/** A word's name, text and times in the composition: all snapping and holding need. */
type Timed = Pick<VoiceWord, "word" | "text" | "start" | "end">;

/** The tracks whose clips are voices that are heard: not muted or hidden, not at silence (the engine's caption rule). */
function heardVoices(audio: CompositionDetail["audio"]): Set<number> {
  return new Set(audio.tracks.filter((t) => t.voice && !t.hidden && t.volume > 0).map((t) => t.n));
}

/** The words each voice clip that is heard plays, from its file's transcript, where it plays them. A muted camera's copy of a voice adds none. Pure. */
export function voiceWordsOf(detail: Pick<CompositionDetail, "audio">, transcripts: ReadonlyMap<string, Transcript>): VoiceWord[] {
  const voices = heardVoices(detail.audio);
  const out: VoiceWord[] = [];
  for (const c of detail.audio.clips) {
    if (!voices.has(c.track) || !(c.volume > 0)) continue;
    const { from, to, at } = soundPlay(c);
    for (const w of transcripts.get(c.file)?.words ?? []) {
      const mid = (w.start + w.end) / 2;
      if (mid >= from && mid < to) out.push({ word: `${c.wordsOf}:${w.id}`, text: w.text, start: at(w.start), end: at(w.end), clip: c.id, file: c.file, id: w.id, fileStart: w.start, fileEnd: w.end, ...(w.heard !== undefined ? { heard: w.heard } : {}), ...(w.retimed ? { retimed: true } : {}) });
    }
  }
  return out.sort((a, b) => a.start - b.start);
}

/** The word edge on this frame, if one is: what a drag snapped to a word lands on. A start wins over an end on the same frame. */
export function wordAtFrame(words: readonly Timed[], frame: number, fps: number): { word: string; edge: "start" | "end"; text: string } | null {
  const start = words.find((w) => Math.round(w.start * fps) === frame);
  if (start) return { word: start.word, edge: "start", text: start.text };
  const end = words.find((w) => Math.round(w.end * fps) === frame);
  return end ? { word: end.word, edge: "end", text: end.text } : null;
}

/** The word nearest a moment, within `reach` seconds of one of its edges: what "hold to the word" offers. */
export function wordNear(words: readonly Timed[], at: number, reach = 0.75): { word: string; edge: "start" | "end"; text: string } | null {
  let best: { word: string; edge: "start" | "end"; text: string; d: number } | null = null;
  for (const w of words)
    for (const edge of ["start", "end"] as const) {
      const d = Math.abs(w[edge] - at);
      // Where one word ends as the next starts, the start is offered.
      if (d <= reach && (!best || d < best.d - 0.002 || (d < best.d + 0.002 && edge === "start" && best.edge === "end"))) best = { word: w.word, edge, text: w.text, d };
    }
  return best && { word: best.word, edge: best.edge, text: best.text };
}

/**
 * The moment of the Script nearest `at` (T3.3), within `reach` seconds, for the AnchorPanel to offer: an
 * action, a beat or a mark at its start, or a mark over a range at its end. Sentences are offered as their
 * words (`wordNear`), and comments aren't held to.
 */
export function momentNear(moments: readonly ScriptMoment[], at: number, reach = 0.75): { id: string; edge: "start" | "end"; text: string } | null {
  let best: { id: string; edge: "start" | "end"; text: string; d: number } | null = null;
  for (const m of moments) {
    if (m.kind === "sentence" || m.kind === "comment") continue;
    for (const [edge, t] of [["start", m.at], ...(m.end !== undefined ? [["end", m.end] as const] : [])] as const) {
      const d = Math.abs(t - at);
      if (d <= reach && (!best || d < best.d - 0.002)) best = { id: m.id, edge, text: m.text, d };
    }
  }
  return best && { id: best.id, edge: best.edge, text: best.text };
}

/**
 * The word being said at `time`, by its place in `words` (sorted by start); -1 between words. A binary
 * search for the last word that has begun, then back a few words in case a long one overlaps it: the
 * first of them said at `time` wins, as it did when this read every word.
 */
export function wordSaidAt(words: readonly VoiceWord[], time: number): number {
  let lo = 0;
  let hi = words.length - 1;
  let last = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (words[mid]!.start - 1e-6 <= time) {
      last = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  let found = -1;
  for (let i = last; i >= 0 && i > last - 8; i--) {
    const w = words[i]!;
    if (time >= w.start - 1e-6 && time < w.end) found = i;
  }
  return found;
}

/** Roving focus along a band of `count` items: where ←/→ (Home, End) take the one at `at`, else null for any other key. Stops at the ends. Pure. */
export function rove(key: string, at: number, count: number): number | null {
  if (key === "ArrowRight") return Math.min(count - 1, at + 1);
  if (key === "ArrowLeft") return Math.max(0, at - 1);
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return null;
}

const PLACES = new WeakMap<readonly VoiceWord[], ReadonlyMap<string, number>>();
/** Each word's place among the voice's, by its name: made once for the voice, however many sounds play it. */
export function placesOf(words: readonly VoiceWord[]): ReadonlyMap<string, number> {
  const known = PLACES.get(words);
  if (known) return known;
  const made = new Map(words.map((w, i) => [w.word, i] as const));
  PLACES.set(words, made);
  return made;
}

/** `t` moved onto the nearest of `targets` within `reach`, else left where it is. Pure. */
export function snapTime(t: number, targets: readonly number[], reach: number): number {
  let best = t;
  let d = reach;
  for (const x of targets)
    if (Math.abs(x - t) <= d) {
      d = Math.abs(x - t);
      best = x;
    }
  return best;
}

/** Where a word's edge snaps in its file: the edges of the quiets either side of the words (HomeStudio#73). */
export function quietEdges(quiets: readonly { start: number; end: number }[]): number[] {
  return quiets.flatMap((q) => [q.start, q.end]);
}

/**
 * The words from `a` to `b` (places in `words`, either order) as a cut asks for them: one run per clip
 * that plays them, first and last word's ids and what they say. Pure.
 */
export function cutRuns(words: readonly VoiceWord[], a: number, b: number): { clip: string; from: string; to: string; text: string }[] {
  const out: { clip: string; from: string; to: string; text: string }[] = [];
  for (const w of words.slice(Math.min(a, b), Math.max(a, b) + 1)) {
    const run = out.at(-1);
    if (run && run.clip === w.clip) Object.assign(run, { to: w.word, text: `${run.text} ${w.text}` });
    else out.push({ clip: w.clip, from: w.word, to: w.word, text: w.text });
  }
  return out;
}

/** The voice a word is of: the clip its words are named by (`<clip>:w<n>`), the same for every piece a cut made of it. */
const voiceOfWord = (word: string): string => word.slice(0, word.lastIndexOf(":"));

/**
 * What cutting the words from `a` to `b` sends (prep-recipes#168, #169): one request to a clip of their voice, its runs one
 * per piece that plays them, so a pick across a join is one change and one Undo; a single run says `from` and `to` as before.
 * Words of two voices are two cuts, refused here with why. Pure.
 */
export function wordCutOf(words: readonly VoiceWord[], a: number, b: number): { clip: string; cut: WordCut; text: string } | { refused: string } | null {
  const runs = cutRuns(words, a, b);
  if (runs.length === 0) return null;
  if (new Set(runs.map((r) => voiceOfWord(r.from))).size > 1) return { refused: "A cut runs within one voice: pick words of one voice clip" };
  const text = runs.map((r) => r.text).join(" ");
  const first = runs[0]!;
  return { clip: first.clip, cut: runs.length === 1 ? { from: first.from, to: first.to } : { runs: runs.map((r) => ({ from: r.from, to: r.to })) }, text };
}

const stemOf = (path: string): string => {
  const base = path.slice(path.lastIndexOf("/") + 1);
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(0, dot) : base;
};

/**
 * The recording whose picture a word cut on this voice clip takes with it (168): a scene plays the recording the voice is named
 * for (`audio/<stem>.m4a` of `<folder>/<stem>.<ext>`), at the voice's speed, the two at the same offset to within half a frame, which
 * is the engine's test. Null when the cut is the sound only. Pure.
 */
export function pictureFollows(detail: Pick<CompositionDetail, "audio" | "shotsInOrder">, clip: string, fps: number): string | null {
  const c = detail.audio.clips.find((x) => x.id === clip);
  if (!c) return null;
  const stem = stemOf(c.file);
  const { rate } = soundPlay(c);
  const leaf = placedLeaves(detail.shotsInOrder).find((l) => !!l.recording && stemOf(l.recording) === stem && (l.rate || 1) === rate && Math.abs(l.start - l.head / rate - (c.start - (c.mediaStart + (c.fileFrom ?? 0)) / rate)) <= 0.5 / fps + 1e-6);
  return leaf?.recording ?? null;
}

/** An anchor in words: `“Four” start +3f`, or for a moment of the Script (T3.3) `◆ graph appears`. */
export function anchorWords(a: Pick<AnchorState, "text" | "word" | "edge" | "frames" | "moment">): string {
  const frames = a.frames ? ` ${a.frames > 0 ? "+" : "−"}${Math.abs(a.frames)}f` : "";
  const what = a.moment ? `◆ ${a.text ?? a.moment}` : isGoneWord(a.word) ? "a word that is gone" : `“${a.text ?? a.word}”`;
  return `${what}${a.edge === "end" ? " end" : ""}${frames}`;
}

/** Why an anchor isn't where it says, in words, or null when it is. */
export function anchorTrouble(a: Pick<AnchorState, "flag" | "moment">): string | null {
  const what = a.moment ? "moment" : "word";
  switch (a.flag) {
    case "cut":
      return `its ${what} was cut: it sits where the cut closed up`;
    case "missing":
      return a.moment ? "its moment is gone from the Script: it stays where it was" : "its word or voice clip is gone: it stays where it was";
    case "first":
      return "the first scene always starts at 0";
    case "conflict":
      return `its ${what} comes before the scene before it can end`;
    case "outside":
      return `its ${what} is outside its scene: it's held at the edge`;
    default:
      return null;
  }
}

const NO_WORDS: VoiceWord[] = [];
const NO_FILES: string[] = [];

/**
 * The voice words of a composition, its voice files' transcripts read once each (the clips' word bands read the same).
 * Made again only when the sound or a transcript changes, not as the composition's other edits come in, so what holds
 * the words (the snap points, the camera lane, the transcript) isn't drawn again for them.
 */
export function useVoiceWords(detail: CompositionDetail | undefined): VoiceWord[] {
  const audio = detail?.audio;
  const name = detail?.name;
  const files = useMemo(() => {
    if (!audio) return NO_FILES;
    const voices = heardVoices(audio);
    return [...new Set(audio.clips.filter((c) => voices.has(c.track) && c.volume > 0).map((c) => c.file))].filter((f) => audio.files.find((x) => x.file === f)?.transcript.state === "done");
  }, [audio]);
  // `combine` runs only when a transcript or what it reads changes, and its answer is kept between renders.
  const combine = useCallback(
    (read: UseQueryResult<Transcript>[]) => {
      if (!audio) return NO_WORDS;
      const transcripts = new Map<string, Transcript>();
      read.forEach((q, i) => q.data && transcripts.set(files[i]!, q.data));
      return voiceWordsOf({ audio }, transcripts);
    },
    [audio, files],
  );
  return useQueries({
    queries: files.map((file) => ({ queryKey: ["transcript", name, file], queryFn: () => api.transcript(name!, file), staleTime: Infinity, retry: retryReach })),
    combine,
  });
}

/** The words inside a stretch of the composition (seconds): those that overlap it, so a word at an edge stays. */
export function wordsInStretch<W extends Pick<VoiceWord, "start" | "end">>(words: readonly W[], from: number, to: number): W[] {
  return words.filter((w) => w.end > from && w.start < to);
}
