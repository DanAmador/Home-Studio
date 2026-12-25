import type { Recording } from "@homestudio/contract/api";
import { prepWords } from "@/lib/library";

/** What each thing a prep computes is called while it is at it. */
const DOING: Record<string, string> = {
  probe: "Reading the video",
  audio: "Taking out the sound",
  peaks: "Drawing the sound",
  words: "Writing down the words",
  speakers: "Finding who is talking",
  speaking: "Finding who is talking",
  "audio-events": "Listening for laughs",
  "people-boxes": "Finding the people",
  people: "Finding the people",
  sections: "Finding the parts",
  "clean-sound": "Cleaning the sound",
  "clean-picture": "Cleaning the picture",
  "cut-out": "Cutting out the background",
};

/** How a recording stands on its card: a bar with what is happening while it is prepared, else one of the shared states. */
export type CardState = { bar: { label: string; value: number | null } } | { is: "ready" | "needs-you" | "failed"; word: string };

export function cardState(r: Pick<Recording, "kind" | "missing" | "prep" | "transcript">): CardState {
  const { text } = prepWords(r);
  if (r.missing) return { is: "failed", word: "Original is gone" };
  const steps = r.prep?.steps ?? [];
  // A picture or a recording heard before there were preps has nothing left to wait for.
  if (text === "words only" || (r.kind === "image" && steps.length === 0)) return { is: "ready", word: "Ready" };
  if (text === "a step failed") return { is: "failed", word: "A step failed" };
  if (text === "Needs a refresh") return { is: "needs-you", word: "Needs a refresh" };
  if (text === "Ready") return { is: "ready", word: "Ready" };
  if (steps.length === 0) return { bar: { label: "Getting ready", value: null } };
  const running = steps.find((s) => s.state === "running");
  const over = steps.filter((s) => s.state !== "queued" && s.state !== "running").length;
  const value = (100 * (over + (running?.progress?.fraction ?? 0))) / steps.length;
  if (!running) return { bar: { label: over ? "Getting ready" : "Waiting its turn", value } };
  return { bar: { label: DOING[running.capability] ?? "Getting ready", value } };
}
