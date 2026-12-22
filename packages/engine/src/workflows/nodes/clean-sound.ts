import type { StepDef } from "../nodes";


import { COMPOSITION_OR_CUT, given, passOn, port, schema, sourceOfCut, subject } from "./shared";

const CLEAN_SOUND_VERSION = "1.0.0";

/** Clean sound (510): a cut's render plays its recording's cleaned sound, made once a recording by the prep and cached. */
const cleanSound: StepDef = {
  id: "clean-sound",
  name: "Clean the sound",
  summary: "Quiets room noise and lifts the audience reactions.",
  stage: "dress",
  version: CLEAN_SOUND_VERSION,
  about:
    "Quiets room noise and lifts the audience reactions. Makes a cut sound finished: its render plays the recording's cleaned sound, the voice split out (DPDFNet) and made clearer, the room's noise and hum taken down, and the room (the audience, in its own stereo) quiet under the talk and riding up as the audience reacts (the prep's sound classes), eased in and out. Made once a recording by its prep, about 7 s a minute of sound the first time, and reused by every cut of it; the render brings it to −14 LUFS. `clean` off plays the sound as recorded. A composition passes through as it is: make it a cut to clean it.",
  takes: COMPOSITION_OR_CUT("clean the sound of"),
  makes: [port("composition", "composition", "The same composition, as it was."), port("cut", "cut", "The same cut, playing the cleaned sound.")],
  params: schema({
    clean: { type: "boolean", default: true, description: "False plays the sound as recorded (a clip that sounds better as it was)." },
    laughs: { anyOf: [{ type: "number", minimum: -30, maximum: 24 }, { const: "off" }], default: 10, description: "The room's level at the audience's strongest reaction, in dB; it rises with the reaction's strength from `room`. off holds the room at `room` all through." },
    room: { type: "number", minimum: -60, maximum: 0, default: -12, description: "The room's level while the audience is quiet, in dB." },
  }),
  lane: "instant",
  tool: "clean_sound",
  cache: false,
  family: "shape",
  needs: { tracks: ["audio-events"], without: "the room is not lifted where the audience reacts" },
  // ponytail: a composition's own render plays its sound as recorded; a per-composition clean sound waits for a need (the comedy pass works on cuts).
  args: (inputs, params, at) => {
    const it = subject(inputs);
    if (it.kind !== "cut") return null;
    return { name: sourceOfCut(it), id: it.id, ...given(params, ["clean", "laughs", "room"]), ...(at ? { run: at.run, item: at.item, node: `clean-sound@${CLEAN_SOUND_VERSION}` } : {}) };
  },
  outputs: (_answer, inputs) => passOn(inputs),
};

export default cleanSound;
