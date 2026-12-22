import type { StepDef } from "../nodes";

import { COMPOSITION_OR_CUT, actsOn, messageOf, passOn, port, schema } from "./shared";

const format: StepDef = {
  id: "format",
  name: "Add a format",
  summary: "Adds another video shape, such as vertical, to the composition.",
  stage: "dress",
  version: "1.1.0",
  about: "Adds another video shape, such as vertical, to the composition. Adds a shape the composition renders in (9:16 by default); for a cut, its source, which its renders are made of. A new format has no framing of its own, so Auto frames it from the film's data track. One already there is fine.",
  takes: COMPOSITION_OR_CUT("add a format to"),
  makes: [port("composition", "composition", "The same composition, with the format."), port("cut", "cut", "The same cut, its source with the format.")],
  params: schema({ format: { type: "string", pattern: "^\\d+x\\d+$", default: "9x16", description: "The format's id, its shape as `<w>x<h>` (9x16, 1x1, 16x9); its short side is 1080 pixels." } }),
  lane: "instant",
  // ponytail: add_format alone; set_framing Auto (247 R5) has nothing to set on a format that has no target yet, and is a later change to a chosen target.
  tool: "add_format",
  cache: false,
  family: "shape",
  args: () => null,
  // A short cut from a source already in that shape renders in it; that is done, not a failure.
  before: async (inputs, params, call) => {
    const id = String(params.format ?? "9x16");
    const [w, h] = id.split("x").map(Number) as [number, number];
    const scale = 1080 / Math.min(w, h);
    await call("add_format", { name: actsOn(inputs), width: Math.round(w * scale), height: Math.round(h * scale) }).catch((error: unknown) => {
      if (!new RegExp(`renders in ${id} already`).test(messageOf(error))) throw error;
    });
  },
  outputs: (_answer, inputs) => passOn(inputs),
};

export default format;
