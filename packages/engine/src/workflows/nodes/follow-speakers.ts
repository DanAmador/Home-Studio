import type { StepDef } from "../nodes";
import { cutSpan } from "./cut-span";

import { COMPOSITION_OR_CUT, actsOn, given, messageOf, passOn, port, schema, subject } from "./shared";

const followSpeakersNode: StepDef = {
  id: "follow-speakers",
  name: "Camera follows who talks",
  summary: "Frames whoever is talking and pans between speakers.",
  stage: "dress",
  shows: "camera",
  version: "1.9.0",
  about:
    "Frames whoever is talking and pans between speakers. The camera follows whoever talks (413): on a recording with two or more people whose speakers its prep found, each shot of its plan (Plan shots' track where it covers the stretch, else planned the same way here, 441) is a camera key framing its people (by default from the waist up, a slice of a neighbour close by at the frame's edge; two or more together from the chest up), one push in to the fixed box where they stand over the shot, pushing in slowly over the hold (`push`; in a two-shot drifting a share, `lean`, toward who talks), and never closer than `zoom` times the picture; every move between shots is a quick whip pan (`pan` seconds, the zoom moving with it) landing just before the new talker speaks, or with `cut` far a cut between framings that don't overlap. For a cut, over its range of its source. The keys are ordinary camera keys of the scenes, one change Undo takes back. With nobody to follow (one person, no speakers yet) it passes through unchanged.",
  takes: COMPOSITION_OR_CUT("follow who talks in"),
  makes: [port("composition", "composition", "The same composition, its camera following who talks."), port("cut", "cut", "The same cut, its source's camera following who talks over its range.")],
  params: schema({
    size: { type: "string", enum: ["chest", "head", "close", "medium", "wide"], default: "chest", description: "How close a turn is framed: chest (waist up), head (head and shoulders), or close, medium, wide of the whole body the people track boxes. One step wider from chest or head is close." },
    gap: { type: "number", minimum: 0, maximum: 30, default: 1.5, description: "In a two-shot, the push leans toward a new talker only at turns this many seconds apart." },
    hold: { type: "number", minimum: 0, maximum: 60, default: 3, description: "When it plans the shots itself: turns all shorter than this, traded back to back, are one two-shot." },
    zoom: { type: "number", minimum: 1, maximum: 10, description: "The most the camera magnifies the picture when it frames someone; unsaid, by the source's resolution (no view narrower than `pixels` source pixels across, at most 3)." },
    pixels: { type: "number", minimum: 16, maximum: 8192, default: 380, description: "The fewest source pixels across the camera's view shows, for the zoom cap when zoom is unsaid." },
    push: { type: "number", minimum: 0, maximum: 0.5, default: 0.2, description: "How much each held framing pushes in, slowly, over a hold of 8 s or more (a share of its scale; shorter holds less, never past zoom); 0 holds still." },
    lean: { type: "number", minimum: 0, maximum: 1, default: 0.35, description: "In a framing of two or more, the share of the way toward whoever talks that the push drifts." },
    pan: { type: "number", minimum: 0, maximum: 5, default: 0.35, description: "Seconds a move between shots takes: a whip pan, eased hard in and out, landing just before the new talker's first word." },
    cut: { type: "string", enum: ["never", "far"], default: "never", description: "Where the camera cuts instead of panning: never, or far, between framings that don't overlap." },
  }),
  lane: "instant",
  tool: "follow_speakers",
  cache: false,
  family: "shape",
  needs: { tracks: ["people", "speaking"], without: "centre framing" },
  args: () => null,
  // Given the cut's id, it leaves alone what a cut the owner approved plays (785). Its work is done before (as the format step's): nobody to follow is done, not a failure.
  before: async (inputs, params, call) => {
    const it = subject(inputs);
    const span = it.kind === "cut" ? { ...(await cutSpan(it, call)), id: it.id } : {};
    await call("follow_speakers", { name: actsOn(inputs), ...span, ...given(params, ["size", "gap", "hold", "zoom", "push", "lean", "pixels", "pan", "cut"]) }).catch((error: unknown) => {
      if (!/Nobody to follow/.test(messageOf(error))) throw error;
    });
  },
  outputs: (_answer, inputs) => passOn(inputs),
};

export default followSpeakersNode;
