import type { CallTool, Ref, StepDef } from "../nodes";
import { freeName } from "./composition";
import { messageOf, port, schema } from "./shared";

/** The variable each scene's label shows, and the cue that shows it reads (`data-var-text`). */
export const LABEL = "label";

type Cue = { id: string; kind: string; text: string; target: string | null; crop: unknown; pad: number; textAt: unknown; formats?: unknown };
type Element = { id: string; props: Record<string, string | undefined> };
type Variable = { id: string; type: string; label?: string; default?: unknown };
type Scene = { slot: string; shot?: string; authored?: boolean; seconds: number; cues: Cue[]; elements: Element[]; variables: Variable[]; copy?: { title: string | null } };
type Detail = { shotsInOrder: Scene[] };
type Timeline = { width: number; height: number; scenes: { slot: string }[] };

/** The label a template without one of its own gets: the scene's words, plain, low in the frame. */
const PLAIN: Omit<Cue, "id" | "text"> = { kind: "caption", target: null, crop: { x: 0, y: 0, w: 1, h: 1 }, pad: 0, textAt: "bottom" };

/** A take's label: its producer's name for it (the manifest's `label`, as the scene's clip title), else its case's name. */
const labelOf = (scene: Scene, take: Ref): string => {
  const data = (take.data ?? {}) as Record<string, unknown>;
  const said = [scene.copy?.title, data.label, data.case].find((v): v is string => typeof v === "string" && v.trim() !== "");
  return said?.trim() ?? take.id.split("/").pop()!;
};

/** A plain 9:16 template made with the studio's own tools: 1080x1920, one sample scene, and one label cue reading `label`. */
async function makePlainTemplate(name: string, sample: { producer: string; shot: string }, call: CallTool): Promise<void> {
  const { shotsInOrder } = (await call("create_composition", { name, shots: [sample], width: 1080, height: 1920 })) as Detail;
  const slot = shotsInOrder[0]!.slot;
  await call("set_cue", {
    name,
    slot,
    cue: { id: `${slot}-label`, kind: "caption", start: 0, duration: shotsInOrder[0]!.seconds, text: "Take", target: null, crop: { x: 0, y: 0, w: 1, h: 1 }, pad: 0, textAt: "top" },
  });
  await call("edit_cue_element", { name, slot, id: `${slot}-label`, props: { "var-text": LABEL } });
}

/**
 * A new composition copied from `template` (its size, look, fonts and any cards), its takes in place of the template's own
 * shot scenes: each take one whole scene, in the order given, its `label` variable its name and a label cue showing it. The
 * label cue copies the template's own (the first cue of its shot scenes that reads `label`), else a plain caption.
 * When `createTemplate` is on (the default) and the store has no `template` yet, creates a plain 1080x1920 one first without ever overwriting an existing one.
 * ponytail: top level only; a template's scenes held inside another scene stay as they are.
 */
async function rowOf(template: string, takes: Ref[], producer: string | undefined, createTemplate: boolean, call: CallTool): Promise<string> {
  const shots = takes.map((t) => {
    const by = (t.data as { producer?: unknown } | undefined)?.producer ?? producer;
    if (typeof by !== "string" || !by) throw new Error(`The take ${t.id} names no producer: set the step's producer.`);
    return { producer: by, shot: t.id };
  });
  let tpl: Timeline;
  try {
    tpl = (await call("timeline", { name: template })) as Timeline;
  } catch (error) {
    if (!createTemplate || !/\b404\b/.test(messageOf(error))) throw error;
    await makePlainTemplate(template, shots[0]!, call);
    tpl = (await call("timeline", { name: template })) as Timeline;
  }
  const name = await freeName(`${template}-row`, call);
  await call("copy_composition", { name: template, to: name, width: tpl.width, height: tpl.height });
  const theirs = new Set(tpl.scenes.map((s) => s.slot));
  const added = (await call("add_shots", { name, shots })) as Detail;
  const own = added.shotsInOrder.filter((s) => theirs.has(s.slot));
  const mine = added.shotsInOrder.filter((s) => !theirs.has(s.slot));
  if (mine.length !== takes.length) throw new Error(`${takes.length} takes went in as ${mine.length} scenes.`);

  // The template's label: the first of its shot scenes' cues that shows `label`.
  const shape = own.flatMap((s) => s.elements.filter((e) => e.props["var-text"] === LABEL).map((e) => s.cues.find((c) => c.id === e.id))).find((c) => c) ?? PLAIN;

  // The template's own footage goes; its cards stay, the takes where its first footage was.
  const footage = own.filter((s) => s.shot && !s.authored);
  for (const s of footage) await call("remove_shot", { name, slot: s.slot });
  const cards = own.filter((s) => !footage.includes(s)).map((s) => s.slot);
  if (cards.length) {
    const first = own.indexOf(footage[0] ?? own[own.length - 1]!);
    const before = own.slice(0, footage.length ? first : own.length).filter((s) => cards.includes(s.slot)).map((s) => s.slot);
    const order = [...before, ...mine.map((s) => s.slot), ...cards.filter((c) => !before.includes(c))];
    await call("set_scene_order", { name, slots: order });
  }

  for (const [i, scene] of mine.entries()) {
    const label = labelOf(scene, takes[i]!);
    const declared = [...scene.variables.filter((v) => v.id !== LABEL), { id: LABEL, type: "string", label: "Label", default: label }];
    await call("set_scene_variables", { name, slot: scene.slot, declared, values: { [LABEL]: label } });
    const { kind, target, crop, pad, textAt, formats } = shape;
    const id = `${scene.slot}-label`;
    await call("set_cue", { name, slot: scene.slot, cue: { id, kind, start: 0, duration: scene.seconds, text: label, target, crop, pad, textAt, ...(formats ? { formats } : {}) } });
    await call("edit_cue_element", { name, slot: scene.slot, id, props: { "var-text": LABEL } });
  }
  return name;
}

/** A text value's words: its `data.text`, else its id (a run input sent as `{ kind: "text", id: "the words" }`). */
const words = (v: Ref | Ref[] | undefined): string | undefined => {
  const one = Array.isArray(v) ? v[0] : v;
  const said = typeof one?.data?.text === "string" ? one.data.text : one?.id;
  return said?.trim() ? said.trim() : undefined;
};

/**
 * Row of takes (733): takes in a row, one scene each, in a new composition shaped like a template. A title and a description
 * (734), when given, are the new composition's title and about: what YouTube's upload goes out under while its delivery says none.
 */
const rowOfTakes: StepDef = {
  id: "row-of-takes",
  name: "Row of takes",
  summary: "Puts takes in a row, one scene each, in a new composition.",
  stage: "bring-in",
  version: "1.3.0",
  about:
    "Puts takes in a row, one scene each, in a new composition. It copies a template composition (its size, look and fonts, and any cards), puts each take in as one whole scene in the order given where the template's own footage was, " +
    "and names each scene's take on screen: its `label` variable is the take's label (its producer's name for it, else its case's), shown by a label cue shaped like the template's own (a cue of its footage that reads `label`), else a plain caption. " +
    "A title and a description, when given, are the new composition's title and about, which an upload goes out under while its delivery says none. " +
    "When `createTemplate` is on (the default) and the store has no template of that name yet, creates a plain 1080x1920 one with one scene and a label cue first; set `createTemplate: false` to fail with 404 instead. An existing template is never overwritten. " +
    "The template is left as it is; every run makes another composition. No song: drop one in by hand in the studio.",
  takes: [
    port("shots", "shots", "The takes, in the order they play.", true),
    { ...port("title", "text", "The new composition's title, as the video goes out."), optional: true },
    { ...port("description", "text", "The new composition's about, as the video's description."), optional: true },
  ],
  makes: [port("composition", "composition", "The new composition, named `<template>-row`; `data.template` names the template.")],
  params: schema(
    {
      template: { type: "string", minLength: 1, description: "The template composition's name, from `composition`'s list: 9:16, with a label cue that reads the scene variable `label`." },
      producer: { type: "string", minLength: 1, description: "The producer of takes that don't say theirs, from `producers`." },
      createTemplate: { type: "boolean", default: true, description: "When on (the default) and the template composition does not exist yet, create a plain 1080x1920 one with one scene and a label cue; set false to fail with 404 instead. Never overwrites an existing one." },
    },
    ["template"],
  ),
  lane: "none",
  tool: null,
  // Every run makes another composition.
  cache: false,
  family: "make",
  args: () => ({}),
  outputs: () => {
    throw new Error('The node "row-of-takes" runs itself.');
  },
  run: async (inputs, params, { call }) => {
    const takes = ([] as Ref[]).concat(inputs.shots ?? []);
    if (!takes.length) throw new Error("No takes to put in a row.");
    const template = String(params.template);
    const name = await rowOf(template, takes, typeof params.producer === "string" ? params.producer : undefined, params.createTemplate !== false, call);
    const [title, about] = [words(inputs.title), words(inputs.description)];
    if (title || about) await call("set_about", { name, ...(title ? { title } : {}), ...(about ? { about } : {}) });
    return { composition: { kind: "composition", id: name, data: { template, shots: takes.map((t) => t.id) } } };
  },
};

export default rowOfTakes;
