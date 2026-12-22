import type { CompositionDetail, CompositionVariable, SceneVariables, VariableValue } from "@homestudio/contract/api";
import { findScene } from "@homestudio/contract/scenes";
import { VARIABLE_ID } from "@homestudio/contract/variables";
import { openComposition } from "@hyperframes/sdk";
import { CompositionError, type CompositionFolders } from "./record";
import { hostIn, sceneFile } from "./root";
import { sceneVariables } from "./scene-shots";

/** A scene's HyperFrames variables: declared on its own root, valued on its host: in `index.html`, or in the file of the holding scene it is inside. */

export { VARIABLE_ID };

/** A host's `data-variable-values`, or none when it has none or they don't read. */
export function valuesOf(text: string | undefined): Record<string, VariableValue> {
  if (!text) return {};
  try {
    const parsed = JSON.parse(text) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed).filter(([, v]) => ["string", "number", "boolean"].includes(typeof v))) as Record<string, VariableValue>;
  } catch {
    return {};
  }
}

/**
 * One scene's HyperFrames variables: its declarations on its own root, replaced whole, and its
 * values on its host (in `index.html`, or in its holder's file), merged (null takes one away). Any composition, a brought-in
 * one's store copy too; HomeStudio writes them from the scene's case when it's added.
 */
export function setVariables(io: CompositionFolders, name: string, change: SceneVariables): Promise<CompositionDetail> {
  return io.one(name, async () => {
    await writeVariables(io, name, change);
    return io.editRead(name, `Composition: ${name}, ${change.slot}'s variables`);
  });
}

/** The variables a scene's file declares now, none when it has no file: what tells a scene that was linked, or set up by hand, from one not yet. */
export async function declaredIn(io: CompositionFolders, name: string, slot: string): Promise<CompositionVariable[]> {
  const host = await hostIn(io, name, slot);
  return sceneVariables((await io.store.readText(io.rel(name, sceneFile(slot, host?.attributes)))) ?? "");
}

/** `setVariables`'s change made inside a change already queued (`io.one`), left for it to commit. */
export async function writeVariables(io: CompositionFolders, name: string, change: SceneVariables): Promise<void> {
  const record = await io.record(name);
  // A brought-in project's scene is any its index.html hosts now, in the file its host loads.
  const host = await hostIn(io, name, change.slot);
  if (record.source ? !host : !findScene(record.shots, change.slot)) throw new CompositionError(404, `"${name}" has no scene "${change.slot}".`);
  for (const v of change.declared ?? []) {
    if (!VARIABLE_ID.test(v.id)) throw new CompositionError(400, `"${v.id}" can't name a variable: letters, digits, _ and -, starting with a letter.`);
    if (v.type === "enum" && !(v.options?.length)) throw new CompositionError(400, `${v.id} is an enum with no options.`);
  }
  const scalar = (v: unknown) => typeof v === "string" || typeof v === "number" || typeof v === "boolean";
  for (const v of change.declared ?? []) if (!scalar(v.default)) throw new CompositionError(400, `${v.id}'s default is a string, a number or a boolean.`);
  for (const [id, v] of Object.entries(change.values ?? {})) {
    if (!VARIABLE_ID.test(id)) throw new CompositionError(400, `"${id}" can't name a variable.`);
    if (v !== null && !scalar(v)) throw new CompositionError(400, `${id}'s value is a string, a number, a boolean, or null to take it away.`);
  }
  if (change.declared) {
    const rel = io.rel(name, sceneFile(change.slot, host?.attributes));
    const doc = await openComposition((await io.store.readText(rel)) ?? "");
    const before = new Map(doc.getVariableDeclarations().map((v) => [v.id, v]));
    for (const id of before.keys()) if (!change.declared.some((v) => v.id === id)) doc.removeVariableDeclaration(id);
    for (const v of change.declared) {
      if (before.has(v.id)) doc.updateVariableDeclaration(v.id, v as never);
      else doc.declareVariable(v as never);
    }
    await io.store.writeText(rel, doc.serialize());
  }
  if (change.values) {
    if (!host) throw new CompositionError(404, `"${name}" has no host for "${change.slot}".`);
    const values: Record<string, VariableValue> = valuesOf(host.attributes["data-variable-values"]);
    for (const [id, v] of Object.entries(change.values)) {
      if (v === null) delete values[id];
      else values[id] = v;
    }
    host.doc.setAttribute(host.id, "data-variable-values", Object.keys(values).length ? JSON.stringify(values) : null);
    await io.store.writeText(host.rel, host.doc.serialize());
  }
}
