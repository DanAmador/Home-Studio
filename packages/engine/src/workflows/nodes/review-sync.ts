import type { StepDef } from "../nodes";




import { one, port, schema } from "./shared";

/** ponytail: 0.6 is the ticket's; Sync's confidence is 1 − 1/(envelope peak ratio), which on the gig of 2026-10-30 was 0.71–0.79 for every clip placed right (ratio 3.4–4.7) and 0.03–0.21 for the wrong pairs (ratio 1.0–1.3), so anything from 0.25 to 0.7 splits them. */
const reviewSync: StepDef = {
  id: "review-sync",
  name: "Check unsure sync",
  summary: "Pauses for you only when a clip's alignment is unsure.",
  stage: "review",
  shows: "sync-review",
  version: "1.0.0",
  about: "Pauses for you only when a clip's alignment is unsure. Parks the item for the owner only when Sync was unsure of a clip (its confidence under the threshold); the review screen lines each clip's sound up on the reference and nudges its offset frame by frame, and Continue sends the edited offsets on. A sure set passes straight through.",
  takes: [port("offsets", "offsets", "Where each clip starts, from Sync.")],
  makes: [port("offsets", "offsets", "The offsets, as the owner left them.")],
  params: schema({ threshold: { type: "number", minimum: 0, maximum: 1, default: 0.6, description: "A clip whose confidence is under this parks the item for a look." } }),
  lane: "none",
  tool: null,
  cache: false,
  family: "gate",
  parks: (inputs, params) => {
    const threshold = typeof params.threshold === "number" ? params.threshold : 0.6;
    const clips = (one(inputs, "offsets").data?.clips ?? []) as { confidence: number }[];
    return clips.some((c) => c.confidence < threshold);
  },
  args: () => ({}),
  outputs: (_answer, inputs) => ({ offsets: one(inputs, "offsets") }),
};

export default reviewSync;
