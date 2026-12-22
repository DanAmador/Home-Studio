import type { Inputs, Ref, StepDef } from "../nodes";

/**
 * A stack's cameras and the wait for their preps (two-new-shows 429): Follow speakers and Who said each line read who is where and
 * who speaks from the picture's own recording, and a stack's reference is a sound, so a Prep of the reference never reaches the
 * cameras. Cameras names them, a Prep fans out over each, and Prepped passes the stack on once those preps ended.
 */

function one(inputs: Inputs, name: string): Ref {
  const v = inputs[name];
  if (!v || Array.isArray(v)) throw new Error(`The input "${name}" must be one value.`);
  return v;
}
const notCalled = (id: string) => () => {
  throw new Error(`The node "${id}" runs itself.`);
};

export const cameras: StepDef = {
  id: "cameras",
  name: "Cameras of a stack",
  summary: "Lists each camera recording in a synced take.",
  stage: "glue",
  version: "1.0.0",
  hidden: true,
  about: "Lists each camera recording in a synced take. The cameras of a stack from Stack: each clip it names with a picture, the ones it left out excepted, so a recording's steps (Prep) run on each. A composition that names no clips is refused, as is one with no camera.",
  takes: [{ name: "composition", kind: "composition", description: "A stack from Stack; `data.clips` names its clips, `data.recording` its reference." }],
  makes: [{ name: "recordings", kind: "recording", list: true, description: "Each camera, `<folder>/<file>`, in the order Sync gave the clips." }],
  params: { type: "object", properties: {}, additionalProperties: false },
  lane: "none",
  tool: null,
  cache: false,
  family: "analyse",
  args: () => ({}),
  outputs: notCalled("cameras"),
  run: async (inputs, _params, { call }) => {
    const c = one(inputs, "composition");
    const clips = c.data?.clips;
    if (!Array.isArray(clips)) throw new Error(`"${c.id}" names no clips: only a stack from Stack does.`);
    const listed = (await call("library", {})) as { folders: { recordings: { path: string; kind: string }[] }[] };
    const pictures = new Set(listed.folders.flatMap((f) => f.recordings).filter((r) => r.kind === "video").map((r) => r.path));
    const left = new Set(((c.data?.skipped ?? []) as { recording: string }[]).map((s) => s.recording));
    const ids = [...new Set((clips as { recording: string }[]).map((k) => k.recording))].filter((id) => id !== c.data?.recording && pictures.has(id) && !left.has(id));
    if (ids.length === 0) throw new Error(`"${c.id}" plays no camera.`);
    return { recordings: ids.map((id): Ref => ({ kind: "recording", id })) };
  },
};

export const prepped: StepDef = {
  id: "prepped",
  name: "Wait for camera preps",
  summary: "Waits until every camera has been analysed, then continues.",
  stage: "glue",
  version: "1.0.0",
  hidden: true,
  about: "Waits until every camera has been analysed, then continues. Passes a composition on once the preps it waits for have ended (`tracks`, a Prep of each of its Cameras, say), so the steps after it read what they learned. A prep that failed is left out and named; when every one failed, it is skipped, as below any failure.",
  takes: [
    { name: "composition", kind: "composition", description: "The composition to pass on." },
    { name: "tracks", kind: "tracks", list: true, description: "The preps to wait for." },
  ],
  makes: [{ name: "composition", kind: "composition", description: "The same composition." }],
  params: { type: "object", properties: {}, additionalProperties: false },
  lane: "none",
  tool: null,
  cache: false,
  family: "analyse",
  args: () => ({}),
  outputs: notCalled("prepped"),
  run: async (inputs) => ({ composition: one(inputs, "composition") }),
};

export default cameras;
