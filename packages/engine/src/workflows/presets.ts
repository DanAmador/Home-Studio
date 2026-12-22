import type { RunPreset, SaveRunPresetRequest } from "@homestudio/contract/api";
import { activeConfiguration, writeConfigurationRunPresets } from "../configuration";
import type { Store } from "../store";
import { WorkflowError } from "./conductor";

/**
 * A user's presets of a workflow (579): saved answers to its run form, in `workflow-presets/<workflow id>.json` as `{ presets }`,
 * or in `<configuration>/run-presets/<workflow id>.json` when saved into the configuration (645).
 */
const file = (id: string) => `workflow-presets/${id}.json`;

export async function readPresets(store: Store, id: string): Promise<RunPreset[]> {
  const own = (await store.readJson<{ presets: RunPreset[] }>(file(id)))?.presets ?? [];
  const conf = activeConfiguration().ownRunPresets[id] ?? [];
  return [...own, ...conf.filter((c) => !own.some((s) => s.id === c.id))];
}

/** Saves one under an id made of its name; a taken id is a 409, so a preset is never replaced unread. */
export async function savePreset(store: Store, id: string, body: SaveRunPresetRequest): Promise<RunPreset> {
  const slug = body.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  if (!slug) throw new WorkflowError(400, "A preset needs a name with a letter or a digit in it.");
  const presets = await readPresets(store, id);
  if (presets.some((p) => p.id === slug)) throw new WorkflowError(409, `There is already a preset "${slug}" of "${id}".`);
  const preset: RunPreset = { id: slug, name: body.name.trim(), answers: body.answers, by: "you", ...(body.steps ? { steps: body.steps } : {}) };
  if (body.where === "configuration") {
    const existing = activeConfiguration().ownRunPresets[id] ?? [];
    writeConfigurationRunPresets(id, [...existing, preset]);
  } else {
    const storeOnly = (await store.readJson<{ presets: RunPreset[] }>(file(id)))?.presets ?? [];
    await store.writeJson(file(id), { presets: [...storeOnly, preset] });
  }
  return preset;
}
