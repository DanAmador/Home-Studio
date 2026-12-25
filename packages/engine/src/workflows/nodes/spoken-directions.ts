import { trackSentences } from "@homestudio/contract/tracks";
import type { VoiceWord, VoiceWordsAnswer } from "../../compositions/voice-words";
import type { Inputs, Ref, RunContext, StepDef } from "../nodes";
import { cutSpan } from "./cut-span";
import { actsOn, COMPOSITION_OR_CUT, port, r3, schema, subject, text } from "./shared";

/**
 * Spoken directions (3d-devlog-worlds 807): reads a recording's timed words, finds each "Direction"
 * spoken after a pause, and takes everything up to the next long pause as one direction — its time,
 * its words, and the story sentence that follows. Hands on the list of directions and the stretches
 * to cut (each holding the cue word, the direction, and its surrounding pauses, and no story word).
 * Turning a direction into a named camera move is the agent's work, not this step's.
 */

export interface TimedWord {
  id: string;
  text: string;
  start: number;
  end: number;
  speaker?: string;
}

export interface SpokenDirection {
  /** 1-based index of the direction in order. */
  index: number;
  /** Time of the direction in recording seconds (start of the cue word). */
  at: number;
  /** Start of the cue word, in recording seconds. */
  start: number;
  /** End of the last word of the direction, in recording seconds. */
  end: number;
  /** Spoken instruction words after the cue word (without the cue word itself). */
  words: string;
  /** Word ids from the cue word through the last word of the direction. */
  wordIds: string[];
  /** The story sentence immediately following the direction (empty if none follows). */
  followingSentence: string;
  /** Time span of the following sentence in recording seconds, when one exists. */
  followingSpan?: { from: number; to: number };
}

export interface CutStretch {
  /** Start of the stretch to cut, including the pause before the cue word (seconds). */
  from: number;
  /** End of the stretch to cut, including the pause after the direction (seconds). */
  to: number;
  /** Word ids inside this cut stretch (cue words and direction words). */
  wordIds: string[];
  /** 1-based indices of the directions covered by this stretch. */
  directionIndices: number[];
}

export interface SpokenDirectionsOptions {
  /** Cue word to match (case-insensitive, ignoring surrounding punctuation). Default: "direction". */
  cue?: string;
  /** Minimum pause before the cue word, in seconds. Default: 0.5. */
  pauseBefore?: number;
  /** Minimum long pause that ends a direction, in seconds. Default: 0.8. */
  longPause?: number;
  /** Pause that ends the following sentence when no terminal punctuation appears, in seconds. Default: 1.0. */
  sentencePause?: number;
  /** Optional start time of the recording/scene stretch (seconds), used for leading pause and cut bounds. Default: 0. */
  from?: number;
  /** Optional end time of the recording/stretch (seconds), used if a direction runs to the end. */
  duration?: number;
}

export interface SpokenDirectionsResult {
  directions: SpokenDirection[];
  cuts: CutStretch[];
}

export const DEFAULT_CUE = "direction";
export const DEFAULT_PAUSE_BEFORE = 0.5;
export const DEFAULT_LONG_PAUSE = 0.8;
export const DEFAULT_SENTENCE_PAUSE = 1.0;

const EPS = 1e-6;

const bare = (word: string): string => word.replace(/^[^a-zA-Z0-9]+|[^a-zA-Z0-9]+$/g, "").toLowerCase();

interface RawDirection {
  cueIdx: number;
  endIdx: number;
}

/**
 * Pure extractor: scans timed words for each cue word ("Direction") preceded by a pause,
 * takes all words up to the next long pause as one direction, and returns both the directions
 * (with their times, words, and following story sentence) and the merged stretches to cut.
 */
export function findSpokenDirections(words: readonly TimedWord[], opts: SpokenDirectionsOptions = {}): SpokenDirectionsResult {
  const cue = bare(opts.cue ?? DEFAULT_CUE) || DEFAULT_CUE;
  const pauseBefore = opts.pauseBefore ?? DEFAULT_PAUSE_BEFORE;
  const longPause = opts.longPause ?? DEFAULT_LONG_PAUSE;
  const sentencePause = opts.sentencePause ?? DEFAULT_SENTENCE_PAUSE;
  const startFloor = opts.from ?? 0;

  const raw: RawDirection[] = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    if (bare(w.text) !== cue) continue;
    const gapBefore = i === 0 ? w.start - startFloor : w.start - words[i - 1]!.end;
    if (gapBefore < pauseBefore - EPS) continue;
    // A cue word with no instruction words before the next long pause (or end) is not a direction.
    if (i + 1 >= words.length) continue;
    if (words[i + 1]!.start - w.end >= longPause - EPS) continue;

    let j = i + 1;
    while (j + 1 < words.length && words[j + 1]!.start - words[j]!.end < longPause - EPS) {
      j++;
    }
    raw.push({ cueIdx: i, endIdx: j });
    i = j;
  }

  const inDirection = new Set<number>();
  const dirByStart = new Map<number, RawDirection>();
  for (const d of raw) {
    dirByStart.set(d.cueIdx, d);
    for (let k = d.cueIdx; k <= d.endIdx; k++) inDirection.add(k);
  }

  const directions: SpokenDirection[] = raw.map((d, idx) => {
    const cueWord = words[d.cueIdx]!;
    const endWord = words[d.endIdx]!;
    const body = words.slice(d.cueIdx + 1, d.endIdx + 1);
    const wordIds = words.slice(d.cueIdx, d.endIdx + 1).map((w) => w.id);

    // First story word after this direction (skipping any back-to-back directions).
    let k = d.endIdx + 1;
    while (k < words.length && dirByStart.has(k)) {
      k = dirByStart.get(k)!.endIdx + 1;
    }

    let storyEnd = k;
    while (storyEnd < words.length && !inDirection.has(storyEnd)) storyEnd++;
    const nextSentence = storyEnd > k ? trackSentences(words.slice(k, storyEnd), { gap: sentencePause })[0] : undefined;

    const followingSentence = nextSentence ? nextSentence.words.map((w) => w.text).join(" ") : "";
    const followingSpan = nextSentence ? { from: r3(nextSentence.start), to: r3(nextSentence.end) } : undefined;

    return {
      index: idx + 1,
      at: r3(cueWord.start),
      start: r3(cueWord.start),
      end: r3(endWord.end),
      words: body.map((w) => w.text).join(" "),
      wordIds,
      followingSentence,
      ...(followingSpan ? { followingSpan } : {}),
    };
  });

  const cuts: CutStretch[] = [];
  for (let idx = 0; idx < raw.length; idx++) {
    const d = raw[idx]!;
    const cueWord = words[d.cueIdx]!;
    const endWord = words[d.endIdx]!;
    const prevWord = d.cueIdx > 0 ? words[d.cueIdx - 1] : undefined;
    const nextWord = d.endIdx + 1 < words.length ? words[d.endIdx + 1] : undefined;

    const from = r3(Math.min(prevWord ? prevWord.end : startFloor, cueWord.start));
    const endFallback = opts.duration !== undefined ? Math.max(endWord.end, opts.duration) : endWord.end;
    const to = r3(Math.max(nextWord ? nextWord.start : endFallback, endWord.end));
    const wordIds = words.slice(d.cueIdx, d.endIdx + 1).map((w) => w.id);

    const last = cuts[cuts.length - 1];
    if (last && from <= last.to + EPS) {
      last.to = r3(Math.max(last.to, to));
      last.wordIds.push(...wordIds);
      last.directionIndices.push(idx + 1);
    } else {
      cuts.push({ from, to, wordIds, directionIndices: [idx + 1] });
    }
  }

  return { directions, cuts };
}

interface WordsScene {
  slot?: string;
  recording?: string;
  source?: string;
  from?: number;
  to?: number;
  shift?: number;
  rate?: number;
  heard?: boolean;
  words: TimedWord[];
}

function scenesFromWordsInput(raw: Ref | Ref[]): WordsScene[] {
  const list = Array.isArray(raw) ? raw : [raw];
  return list.map((ref) => {
    const d = ref.data ?? {};
    const words = Array.isArray(d.words)
      ? (d.words as VoiceWord[]).filter(
          (w): w is TimedWord =>
            !!w && typeof w.id === "string" && typeof w.text === "string" && typeof w.start === "number" && typeof w.end === "number",
        )
      : [];
    return {
      ...(typeof d.slot === "string" ? { slot: d.slot } : {}),
      ...(typeof d.recording === "string" ? { recording: d.recording } : {}),
      ...(typeof d.from === "number" ? { from: d.from } : {}),
      ...(typeof d.to === "number" ? { to: d.to } : {}),
      ...(typeof d.shift === "number" ? { shift: d.shift } : {}),
      ...(typeof d.rate === "number" ? { rate: d.rate } : {}),
      ...(typeof d.heard === "boolean" ? { heard: d.heard } : {}),
      words,
    };
  });
}

export async function run(inputs: Inputs, params: Record<string, unknown>, { call }: RunContext): Promise<Inputs> {
  const heard = params.heard !== false;
  const hasSource = inputs.composition !== undefined || inputs.cut !== undefined;
  let scenes: WordsScene[];
  if (inputs.words !== undefined) {
    scenes = scenesFromWordsInput(inputs.words);
    if (heard && scenes.some((sc) => sc.heard === false)) {
      if (hasSource) {
        const it = subject(inputs);
        const source = actsOn(inputs);
        const span = it.kind === "cut" ? await cutSpan(it, call) : {};
        const answer = (await call("voice_words", { name: source, ...span, heard: true })) as VoiceWordsAnswer;
        scenes = (answer.scenes ?? []).map((sc) => ({
          slot: sc.slot,
          recording: sc.recording,
          source,
          from: sc.from,
          to: sc.to,
          shift: sc.shift,
          rate: sc.rate,
          heard: answer.heard,
          words: sc.words,
        }));
      } else {
        throw new Error(
          'spoken-directions needs heard word times (to undo transcriber stretching over pauses): turn on "heard" on the Words step, wire a composition or cut directly, or set heard: false on spoken-directions.',
        );
      }
    }
  } else if (hasSource) {
    const it = subject(inputs);
    const source = actsOn(inputs);
    const span = it.kind === "cut" ? await cutSpan(it, call) : {};
    const answer = (await call("voice_words", { name: source, ...span, heard })) as VoiceWordsAnswer;
    scenes = (answer.scenes ?? []).map((sc) => ({
      slot: sc.slot,
      recording: sc.recording,
      source,
      from: sc.from,
      to: sc.to,
      shift: sc.shift,
      rate: sc.rate,
      heard: answer.heard,
      words: sc.words,
    }));
  } else {
    throw new Error("Wire words, a composition, or a cut into spoken-directions.");
  }

  const cue = text(params.cue) ?? DEFAULT_CUE;
  const pauseBefore = typeof params.pauseBefore === "number" ? params.pauseBefore : DEFAULT_PAUSE_BEFORE;
  const longPause = typeof params.longPause === "number" ? params.longPause : DEFAULT_LONG_PAUSE;

  const directions: Ref[] = [];
  const cuts: Ref[] = [];
  let dirOffset = 0;

  for (const sc of scenes) {
    const found = findSpokenDirections(sc.words, { cue, pauseBefore, longPause, from: sc.from, duration: sc.to });
    const meta = {
      ...(sc.recording ? { recording: sc.recording } : {}),
      ...(sc.source ? { source: sc.source } : {}),
      ...(sc.slot ? { slot: sc.slot } : {}),
      ...(typeof sc.shift === "number" ? { shift: sc.shift } : {}),
      ...(typeof sc.rate === "number" ? { rate: sc.rate } : {}),
    };

    for (const d of found.directions) {
      const index = dirOffset + d.index;
      directions.push({
        kind: "text",
        id: `direction-${index}`,
        data: {
          ...meta,
          index,
          at: d.at,
          start: d.start,
          end: d.end,
          words: d.words,
          text: d.words,
          wordIds: d.wordIds,
          followingSentence: d.followingSentence,
          ...(d.followingSpan ? { followingSpan: d.followingSpan } : {}),
        },
      });
    }

    for (const c of found.cuts) {
      cuts.push({
        kind: "bit",
        id: `cut-${cuts.length + 1}`,
        data: {
          ...meta,
          from: c.from,
          to: c.to,
          wordIds: c.wordIds,
          directionIndices: c.directionIndices.map((n) => dirOffset + n),
        },
      });
    }

    dirOffset += found.directions.length;
  }

  return { directions, cuts };
}

const spokenDirections: StepDef = {
  id: "spoken-directions",
  name: "Spoken directions",
  summary: "Finds spoken directions in the words and marks them to cut.",
  stage: "find",
  version: "1.1.1",
  about:
    'Finds the directions you speak and marks them to remove. Reads the recording\'s heard word times (from the Words step with Heard on, or directly from a composition or cut), finds each "Direction" spoken after a pause, and takes everything up to the next long pause as one direction: its time (in recording seconds; add shift for the film), its words and the sentence that follows. Hands on the list of directions and the stretches to remove, each holding the cue word, the direction and its pauses, and no word of the story.',
  takes: [
    { ...port("words", "words", "The recording's spoken words, from the Words step (with Heard on, unless heard is turned off here).", true), optional: true },
    ...COMPOSITION_OR_CUT("find spoken directions in"),
  ],
  makes: [
    port("directions", "text", "Each spoken direction: its time (in recording seconds; add shift for the film), its words and the sentence that follows.", true),
    port("cuts", "bit", "The stretches to remove from the story (in recording seconds; add shift for the film): each holds the cue word, the direction and its pauses, and no word of the story.", true),
  ],
  params: schema({
    cue: { type: "string", minLength: 1, default: DEFAULT_CUE, description: 'The word that starts a spoken direction (case-insensitive): "direction" by default.' },
    pauseBefore: { type: "number", minimum: 0, default: DEFAULT_PAUSE_BEFORE, description: "Minimum pause before the cue word, in seconds: 0.5 by default." },
    longPause: { type: "number", minimum: 0.1, default: DEFAULT_LONG_PAUSE, description: "Minimum pause after the direction that ends it, in seconds: 0.8 by default." },
    heard: { type: "boolean", default: true, description: "Use heard word times (voice onsets, undoing transcriber stretching over pauses) instead of raw transcriber times. On by default." },
  }),
  lane: "instant",
  tool: null,
  cache: false,
  family: "analyse",
  args: () => ({}),
  outputs: () => {
    throw new Error('The node "spoken-directions" runs itself.');
  },
  run,
};

export default spokenDirections;
