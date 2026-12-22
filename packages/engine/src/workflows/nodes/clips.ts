import type { StepDef } from "../nodes";


import { port, schema } from "./shared";

/** A library file the workflow is pinned to (283): an unfilled Clips source is an open input of kind recording, not a step. ponytail: the file is read once, here; a pinned file can't be a list. */
const clips: StepDef = {
  id: "clips",
  name: "Pinned recording",
  summary: "Reads the library recording this workflow is pinned to.",
  stage: "bring-in",
  version: "1.0.0",
  hidden: true,
  about: "Reads the library recording this workflow is pinned to. A library recording the workflow is pinned to: a clip it always works on. Leave a clip out (an open input) and Run asks for one, or several, each its own branch.",
  takes: [],
  makes: [port("recording", "recording", "The pinned library recording, `<folder>/<file>`.")],
  params: schema({ recording: { type: "string", pattern: "^[^/]+/.+$", description: "The library path, `<folder>/<file>`, from `library`." } }, ["recording"]),
  lane: "none",
  tool: null,
  cache: false,
  family: "source",
  args: () => ({}),
  outputs: () => {
    throw new Error('The node "clips" runs itself: its output is its param.');
  },
  run: async (_inputs, params, { call }) => {
    const recording = String(params.recording);
    await call("recording_tracks", { recording }); // refused for a recording the library hasn't
    return { recording: { kind: "recording", id: recording } };
  },
};

export default clips;
