import type { CallTool, Ref, StepDef } from "../nodes";
import { messageOf, nameOfFile, port, schema } from "./shared";

type Scene = { slot: string; recording?: string; path?: string[]; start: number; scenes?: Scene[] };
type Clip = { id: string; recording?: string | null; start: number };
type Timeline = { width: number; height: number; scenes: Scene[]; audio: { tracks: { clips: Clip[] }[] } };

const read = (name: string, call: CallTool) => call("timeline", { name }) as Promise<Timeline>;

/** The leaf scenes of a level, depth first. */
const leaves = (scenes: Scene[]): Scene[] => scenes.flatMap((s) => (s.scenes ? leaves(s.scenes) : [s]));
const clipsOf = (tl: Timeline): Clip[] => tl.audio.tracks.flatMap((t) => t.clips);
/** The scenes of one level, `path` the holders down to it (empty: the top). */
const levelOf = (tl: Timeline, path: string[]): Scene[] => path.reduce<Scene[]>((level, slot) => level.find((s) => s.slot === slot)?.scenes ?? [], tl.scenes);

/** The first name `<base>`, `<base>-2`… no composition has. */
export async function freeName(base: string, call: CallTool): Promise<string> {
  for (let n = 1; n <= 50; n++) {
    const name = n === 1 ? base : `${base}-${n}`;
    try {
      await read(name, call);
    } catch (error) {
      if (/\b404\b/.test(messageOf(error))) return name;
      throw error;
    }
  }
  throw new Error(`The 50 names after ${base} are taken.`);
}

/**
 * A new composition shaped like `template`, playing `recording` where the template played its own: the copy keeps its scenes, look and cues;
 * the template's recording footage (its scenes and its sound) goes, and the recording is put on by `add_recording` at the place the first
 * went, its voice moved to play with it. ponytail: every recording of the template becomes the one recording (a multi-camera template
 * keeps no second camera); the cues on the scenes that played the template's recording go with them, since they name its moments, and
 * `swap_footage` swaps a shot of a recipe, which a recording is not.
 */
async function fromTemplate(template: string, recording: string, call: CallTool): Promise<string> {
  const tpl = await read(template, call);
  const name = await freeName(`${template}-${nameOfFile(recording)}`, call);
  await call("copy_composition", { name: template, to: name, width: tpl.width, height: tpl.height });
  const copy = await read(name, call);
  const theirs = new Set([...leaves(copy.scenes).flatMap((s) => (s.recording ? [s.recording] : [])), ...clipsOf(copy).flatMap((c) => (c.recording ? [c.recording] : []))]);
  const old = leaves(copy.scenes).filter((s) => s.recording && theirs.has(s.recording));
  // Where the new scene goes: the level of the first scene that played the template's footage, in the place it was.
  const path = old[0]?.path ?? [];
  const before = levelOf(copy, path).map((s) => s.slot);
  const gone = new Set(old.filter((s) => (s.path ?? []).join("/") === path.join("/")).map((s) => s.slot));
  const at = old[0] ? before.slice(0, before.indexOf(old[0].slot)).filter((s) => !gone.has(s)).length : before.length;
  for (const clip of clipsOf(copy).filter((c) => c.recording && theirs.has(c.recording))) await call("remove_audio_clip", { name, id: clip.id });
  for (const scene of old) await call("remove_shot", { name, slot: scene.slot });
  const had = new Set(clipsOf(await read(name, call)).map((c) => c.id));
  await call("add_recording", { name, recording, ...(path.length ? { in: path[path.length - 1] } : {}) });
  const now = await read(name, call);
  const kept = levelOf(now, path).map((s) => s.slot);
  const added = kept.filter((s) => !before.includes(s) || gone.has(s)).pop();
  if (added && kept.indexOf(added) !== at) {
    const rest = kept.filter((s) => s !== added);
    await call("set_scene_order", { name, slots: [...rest.slice(0, at), added, ...rest.slice(at)], ...(path.length ? { in: path[path.length - 1] } : {}) });
  }
  // Its voice plays with its scene, wherever the scene now is.
  const scene = leaves((await read(name, call)).scenes).find((s) => s.recording === recording);
  const voice = clipsOf(await read(name, call)).find((c) => !had.has(c.id) && c.recording === recording);
  if (scene && voice && Math.abs(voice.start - scene.start) > 0.001) await call("edit_audio_clip", { name, id: voice.id, start: scene.start });
  return name;
}

/** Composition (285): a composition by name, as a source; or, given recordings, the template of a new composition each. */
const composition: StepDef = {
  id: "composition",
  name: "Composition",
  summary: "An existing composition, or a template for a new one per recording.",
  stage: "bring-in",
  version: "1.0.0",
  about: "An existing composition, or a template for a new one per recording. With no recording wired, makes the composition of that name, to re-process it. With recordings wired, makes one new composition per recording, copied from the composition (its scenes, look and cues) with its recording footage swapped for that recording; the template is left as it is, and each new composition's changes can be undone in it.",
  takes: [{ ...port("recording", "recording", "A recording to make a new composition of, shaped like the template; none: the composition itself."), optional: true }],
  makes: [port("composition", "composition", "The composition, or the new one made of the recording; `data.template` names the template.")],
  params: schema({ composition: { type: "string", minLength: 1, description: "The composition's name, from `composition`'s list: the one to re-process, or the template." } }, ["composition"]),
  lane: "none",
  tool: null,
  cache: false,
  family: "source",
  args: () => ({}),
  outputs: () => {
    throw new Error('The node "composition" runs itself.');
  },
  run: async (inputs, params, { call }) => {
    const template = String(params.composition);
    const given = inputs.recording as Ref | undefined;
    if (!given || Array.isArray(given)) {
      await read(template, call); // refused for a composition there isn't
      return { composition: { kind: "composition", id: template } };
    }
    return { composition: { kind: "composition", id: await fromTemplate(template, given.id, call), data: { template, recording: given.id } } };
  },
};

export default composition;
