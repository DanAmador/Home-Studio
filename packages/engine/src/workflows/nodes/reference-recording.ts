import type { StepDef } from "../nodes";


import { one, port, schema } from "./shared";

/** The recording a stack is of (295): a step that takes a recording (Prep) runs on the reference recording, which the stack names. ponytail: not cached, it is a field read. */
const referenceRecording: StepDef = {
  id: "reference-recording",
  was: ["its-recording"],
  name: "The reference recording",
  summary: "Reads the recording a synced take is lined up to.",
  stage: "read",
  hidden: true,
  version: "1.0.0",
  about: "Reads the recording a synced take is lined up to. The recording a composition plays as its reference: a stack from Stack names the recording the rest is synced to, which this makes as a recording, so a recording's steps (Prep) run on it. A composition that names none is refused.",
  takes: [port("composition", "composition", "A stack from Stack; `data.recording` is its reference.")],
  makes: [port("recording", "recording", "The reference recording, `<folder>/<file>`.")],
  params: schema({}),
  lane: "none",
  tool: null,
  cache: false,
  family: "analyse",
  args: () => ({}),
  outputs: () => {
    throw new Error('The node "reference-recording" runs itself: its output is its input\'s reference.');
  },
  run: async (inputs) => {
    const c = one(inputs, "composition");
    const recording = c.data?.recording;
    if (typeof recording !== "string" || recording === "") throw new Error(`"${c.id}" names no recording it is of: only a stack from Stack does.`);
    return { recording: { kind: "recording", id: recording } };
  },
};

export default referenceRecording;
