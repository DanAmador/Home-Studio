import type { StepDef } from "../nodes";



import { COMPOSITION_OR_CUT, given, passOn, port, schema, sourceOfCut, subject } from "./shared";

const BETTER_PICTURE_VERSION = "1.0.0";

/** Better picture (511): a cut's render plays its recording's cleaned picture, made once a recording by the prep with a light grade baked in. */
const betterPicture: StepDef = {
  id: "better-picture",
  name: "Better the picture",
  summary: "Cleans noise and brightens dark footage.",
  stage: "dress",
  version: BETTER_PICTURE_VERSION,
  about:
    "Cleans noise and brightens dark footage. Makes a dark room's footage look better: a cut's render plays the recording's cleaned picture, less noise in the shadows (ffmpeg's hqdn3d, the same frames and size) and a light lift for a dim room (HyperFrames' night-lift grade at 0.6, a touch cooler, baked in). Made once a recording by its prep, about 55 s a minute of 4K the first time, and reused by every cut of it; a render takes no longer than today's. `better` off plays the picture as recorded; `grade` off plays the cleaned picture with no lift. A composition passes through as it is: make it a cut to better it.",
  takes: COMPOSITION_OR_CUT("better the picture of"),
  makes: [port("composition", "composition", "The same composition, as it was."), port("cut", "cut", "The same cut, playing the better picture.")],
  params: schema({
    better: { type: "boolean", default: true, description: "False plays the picture as recorded (a clip that looks better as it was)." },
    grade: { type: "boolean", default: true, description: "False plays the cleaned picture with no lift (made once more for the recording)." },
  }),
  lane: "instant",
  tool: "better_picture",
  cache: false,
  family: "shape",
  // ponytail: a composition's own render plays its picture as recorded; a per-composition better picture waits for a need (the comedy pass works on cuts).
  args: (inputs, params, at) => {
    const it = subject(inputs);
    if (it.kind !== "cut") return null;
    return { name: sourceOfCut(it), id: it.id, ...given(params, ["better", "grade"]), ...(at ? { run: at.run, item: at.item, node: `better-picture@${BETTER_PICTURE_VERSION}` } : {}) };
  },
  outputs: (_answer, inputs) => passOn(inputs),
};

export default betterPicture;
