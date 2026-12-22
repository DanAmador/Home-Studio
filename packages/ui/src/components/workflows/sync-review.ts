import type { WorkflowValue } from "@homestudio/contract/api";

/** ponytail: Review sync counts frames at 25 fps; the offsets are in seconds and a composition's own fps isn't known to the run. */
export const FPS = 25;

export interface SyncClip {
  recording: string;
  offset_s: number;
  confidence: number;
}

/** The clips of an offsets value, as Sync made them. */
export const clipsOf = (v: WorkflowValue): SyncClip[] => ((v.data?.clips ?? []) as SyncClip[]).map((c) => ({ ...c }));

/** Frames to seconds and back, rounded to the frame. */
export const framesOf = (seconds: number): number => Math.round(seconds * FPS);
export const secondsOf = (frames: number): number => frames / FPS;

/** A clip's offset moved by `frames` (negative: earlier), kept to whole frames so a nudge never drifts. */
export const nudge = (offset_s: number, frames: number): number => secondsOf(framesOf(offset_s) + frames);

/** The offsets value with the clip `recording` nudged; the others, the reference and the id as they were. */
export function nudged(v: WorkflowValue, recording: string, frames: number): WorkflowValue {
  const clips = clipsOf(v).map((c) => (c.recording === recording ? { ...c, offset_s: nudge(c.offset_s, frames) } : c));
  return { ...v, data: { ...v.data, clips } };
}

/** `+1.240 s`, with the sign. */
export const signed = (s: number): string => `${s < 0 ? "-" : "+"}${Math.abs(s).toFixed(3)} s`;
