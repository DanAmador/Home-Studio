import type { RecordRun } from "@homestudio/contract/api";

const clips = (n: number) => `${n} ${n === 1 ? "clip" : "clips"}`;

/** A recording in a line (HomeStudio#95): what the person at the recorder's window does next, or how it ended. */
export function recordLine(s: RecordRun): string {
  if (s.outcome?.state === "done") return `Kept ${clips(s.outcome.clips)} in ${s.outcome.performance} and wrote the recipe ${s.outcome.recipe}.`;
  if (s.outcome) return s.outcome.message;
  if (s.cancelling) return "Cancelling: nothing is kept.";
  if (!s.open) return "Opening the app in its own window…";
  const live = s.clips.findIndex((c) => c.recording);
  if (live >= 0) return `Recording clip ${live + 1}: Stop ends it.`;
  if (s.clips.length === 0) return "The app is open in its own window: press Record in its panel to start a clip.";
  return `${clips(s.clips.length)} recorded: Record starts another, Done keeps them and writes the recipe.`;
}
