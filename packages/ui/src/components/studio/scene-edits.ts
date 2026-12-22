import type { CatalogEntry, ParameterSpec } from "@homestudio/contract";
import type { SceneVariables } from "@homestudio/contract/api";
import { linkableParameters, linkOf, toVariable, VARIABLE_ID } from "@homestudio/contract/variables";
import { differing, type Values } from "../recipe-editor/model";

/** What a scene's settings are written as, and what's held of an edit: pure, so the inspector and the timeline write the same. */

/**
 * The change that keeps `patch` as a scene's variables, one write. A scene already linked gets the values given. Its
 * first edit links it: every parameter a variable can be made of (`linkableParameters`) declared from its case's
 * values with the patch over them. A parameter the scene doesn't declare (the view's size, its camera) is kept as a
 * plain value either way, so an edit to it is never lost; a name a variable can't take is never sent.
 */
export function variableChange(specs: ParameterSpec[], raw: Record<string, unknown>, patch: Values, entries: CatalogEntry[] | null, linked: boolean): Omit<SceneVariables, "slot"> {
  const byName = new Map(specs.map((s) => [s.name, s]));
  const plain = Object.fromEntries(Object.entries(patch).flatMap(([n, v]) => (byName.has(n) && VARIABLE_ID.test(n) ? [[n, toVariable(byName.get(n)!, v)]] : [])));
  if (linked) return { values: plain };
  const made = linkOf(linkableParameters(specs), { ...raw, ...patch }, entries);
  return { declared: made.declared, values: { ...made.values, ...plain } };
}

/**
 * What of an edit is held: only the settings that differ from the case, so a case changed elsewhere (a tool, another
 * browser) isn't overridden by a copy of its old values. None when nothing differs.
 */
export function heldPatch(specs: ParameterSpec[], next: Values, base: Values): Values | undefined {
  const names = differing(specs, next, base);
  return names.length ? Object.fromEntries(names.map((n) => [n, next[n]])) : undefined;
}
