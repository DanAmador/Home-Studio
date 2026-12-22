import type { CutRangePromoted } from "@homestudio/contract/api";
import type { StepDef } from "../nodes";


import { one, port, schema, sourceOfCut } from "./shared";

/** Make it a composition (349, T14) as a step: for a workflow that needs a composition of a cut (Join in order, a look, Publish). */
const promote: StepDef = {
  id: "promote",
  name: "Make it a composition",
  summary: "Turns a cut into a composition of its own.",
  stage: "export",
  version: "1.0.0",
  about: "Turns a cut into a composition of its own. Makes a cut a composition of its own, as Make it a composition does on the Cuts lane: its span of the source placed on a new composition, every camera and lapel in sync, named after it. The cut then says it was promoted. For steps that need a composition: Join in order, Apply a look, Publish to YouTube.",
  takes: [port("cut", "cut", "A cut from Mark cuts.")],
  makes: [port("composition", "composition", "The cut as a composition of its own; its `meta:source` names the source and the cut.")],
  params: schema({}),
  lane: "instant",
  tool: "promote_cut",
  cache: false,
  family: "make",
  args: (inputs) => {
    const cut = one(inputs, "cut");
    return { name: sourceOfCut(cut), id: cut.id };
  },
  outputs: (answer) => ({ composition: { kind: "composition", id: (answer as CutRangePromoted).composition } }),
};

export default promote;
