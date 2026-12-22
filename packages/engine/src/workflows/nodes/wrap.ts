import type { Inputs, StepDef } from "../nodes";
import { nameOfFile, one, port, recordingSource, schema } from "./shared";

/** The composition a wrap is making, by the inputs its item was given: `args` names it, `before` makes it and may take another name when this one is used. */
const wrapping = new WeakMap<Inputs, { name: string; recording: string }>();

/** The coercion of a recording into a composition (283): not in the palette, a step only `prepare` adds where a recording is sent to a composition input. */
const wrap: StepDef = {
  id: "wrap",
  name: "Wrap recording",
  summary: "Wraps a recording into a composition that plays it whole.",
  stage: "bring-in",
  version: "1.1.0",
  hidden: true,
  about: "Wraps a recording into a composition that plays it whole. Finds the composition that already plays the recording whole, else makes one named after it: what a recording sent to a composition input becomes. Added by the run, never by hand.",
  takes: [port("recording", "recording", "A library recording, `<folder>/<file>`.")],
  makes: [port("composition", "composition", "The new composition; `data.recording` is the recording.")],
  params: schema({}),
  lane: "instant",
  tool: "add_recording",
  // A new composition every run: never reused.
  cache: false,
  family: "make",
  // The work is `before`'s: the composition that already plays the recording whole is found again (the project's show, 553), else made, so the tool itself is not called.
  args: (inputs) => {
    const id = one(inputs, "recording").id;
    wrapping.set(inputs, { name: nameOfFile(id), recording: id });
    return null;
  },
  before: async (inputs, _params, call) => {
    const args = wrapping.get(inputs)!;
    args.name = (await recordingSource(args.recording, call)).name;
  },
  outputs: (_answer, inputs) => ({ composition: { kind: "composition", id: wrapping.get(inputs)!.name, data: { recording: one(inputs, "recording").id } } }),
};

export default wrap;
