import type { AudioClip } from "./api";

/**
 * Where a sound plays its file, both ways: seconds of the timeline and seconds of the file. A sound at `rate` plays `rate`
 * seconds of its file in one second (its pitch kept), so `duration` is the timeline's and `duration * rate` the file's.
 * Pure, and the one place this is worked out: the engine's cuts, words and captions and the studio's lanes all read it.
 */
export interface SoundPlay {
  rate: number;
  /** The file's seconds it plays. */
  from: number;
  to: number;
  /** When it plays a second of its file, held to the part it plays. */
  at(second: number): number;
  /** The second of its file it plays at a moment of the timeline, held to nothing. */
  second(at: number): number;
}

export function soundPlay(c: Pick<AudioClip, "start" | "duration" | "mediaStart" | "rate">): SoundPlay {
  const rate = c.rate && c.rate > 0 ? c.rate : 1;
  const from = c.mediaStart;
  const to = from + c.duration * rate;
  return {
    rate,
    from,
    to,
    at: (second) => c.start + (Math.min(to, Math.max(from, second)) - from) / rate,
    second: (at) => from + (at - c.start) * rate,
  };
}
