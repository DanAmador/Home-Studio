import type { CutRangeAnswer } from "@homestudio/contract/api";
import type { Inputs, StepDef } from "../nodes";
import { COMPOSITION_OR_CUT, port, schema, sourceOfCut, subject } from "./shared";

const HOOK_TRIM_VERSION = "2.1.0";

const hookTrim: StepDef = {
  id: "hook-trim",
  name: "Start at the hook",
  summary: "Starts the clip where the hook begins.",
  stage: "dress",
  version: HOOK_TRIM_VERSION,
  about:
    "Starts the clip where the hook begins. Starts the short later, where the pick said the hook begins. A cut (a range of its source) gets that moment as its `start`, where it plays and renders from, nothing cut again. A composition (a recording's cut) is cut again from there (a recut), so its picture and its voice start together and its source span says the new start. With no start, it passes through unchanged.",
  takes: COMPOSITION_OR_CUT("start later"),
  makes: [port("composition", "composition", "The same composition, its scene starting later."), port("cut", "cut", "The same cut, playing from its start.")],
  params: schema({ start: { type: "number", minimum: 0, description: "Where to start, in the recording's seconds for a composition and the source's for a cut; the pick's own start when left out." } }),
  lane: "instant",
  tool: "trim_scene_head",
  toolFor: (inputs) => (inputs.cut ? "edit_cut_edges" : "trim_scene_head"),
  cache: false,
  family: "shape",
  args: (inputs, params, at) => {
    const c = subject(inputs);
    const head = params.start ?? c.data?.start;
    if (typeof head !== "number") return null;
    if (c.kind === "cut") return { name: sourceOfCut(c), id: c.id, start: head, ...(at ? { run: at.run, item: at.item, node: `hook-trim@${HOOK_TRIM_VERSION}` } : {}) };
    if (typeof c.data?.slot !== "string") throw new Error(`"${c.id}" has no slot to trim.`);
    return { name: c.id, slot: c.data.slot, head };
  },
  outputs: (answer, inputs): Inputs => {
    const c = subject(inputs);
    if (c.kind !== "cut") return { composition: c };
    const start = (answer as CutRangeAnswer | undefined)?.range?.start;
    return { cut: start === undefined ? c : { ...c, data: { ...c.data, start } } };
  },
};

export default hookTrim;
