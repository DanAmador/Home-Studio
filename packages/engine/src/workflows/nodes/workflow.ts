import type { StepDef } from "../nodes";
import { schema } from "./shared";

/** Listed with no ports: what it takes and makes are the named workflow's, which `check` resolves, and a run holds that workflow's steps in its place (run.ts `flatten`). */
const workflow: StepDef = {
  id: "workflow",
  name: "Use a workflow",
  summary: "Runs another saved workflow as a single step.",
  stage: "glue",
  version: "1.1.0",
  about: "Runs another saved workflow as a single step. Runs a saved workflow as one step: it takes that workflow's open inputs and makes the outputs none of its steps reads, by their names. Its steps run in this run as `<this step>/<its step>`, on this run's Claude cap, and a Review among them parks this run.",
  takes: [],
  makes: [],
  params: schema(
    {
      workflow: { type: "string", pattern: "^[a-z0-9][a-z0-9-]*$", description: "The saved workflow's id." },
      preset: { type: "string", minLength: 1, description: "One of that workflow's presets by id, when it has presets." },
    },
    ["workflow"],
  ),
  lane: "none",
  tool: null,
  cache: false,
  family: null,
  args: () => {
    throw new Error('A "workflow" step is its workflow\'s steps in the run; it is never called itself.');
  },
  outputs: () => {
    throw new Error('A "workflow" step is its workflow\'s steps in the run; it makes nothing itself.');
  },
};

export default workflow;
