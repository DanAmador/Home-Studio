import type { CompositionDetail } from "@homestudio/contract/api";
import type { AppliedFormula, Formula, FormulaBlock, FormulaStep } from "@homestudio/contract/formulas";
import { placedLeaves } from "@homestudio/contract/scenes";

/**
 * The words the Project sheet says about formulas (HomeStudio#128, map #118). A formula is what a composition is
 * made of, kept under a name; what it is made of is blocks and components of HyperFrames' registry, and there is
 * no umbrella word over them (*module* is the producer module, *catalog* a producer's catalog: CONTEXT.md).
 *
 * Everything here is read out of the engine's own answers: what a composition says it is made of is the
 * `block` and `components` its scenes carry, and what applying came to is the per-step account.
 */

/** A registry name as a person says it: `title-card` is the title card. */
export const plainName = (name: string): string => name.replace(/[-_]+/g, " ").trim();

/** Seconds as the sheet says them: whole when whole, one decimal otherwise. */
export const secondsSaid = (seconds: number): string => `${Number.isInteger(seconds) ? seconds : Math.round(seconds * 10) / 10} s`;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** What a composition says it is made of, in the order of its cut: each block, then the components on any scene. */
export interface MadeOf {
  /** The scenes that carry something, in cut order. */
  scenes: { slot: string; block?: string; components: string[] }[];
  blocks: number;
  components: number;
}

export function madeOf(detail: Pick<CompositionDetail, "shotsInOrder">): MadeOf {
  const scenes = placedLeaves(detail.shotsInOrder)
    .filter((s) => s.block || (s.components?.length ?? 0) > 0)
    .map((s) => ({ slot: s.slot, ...(s.block ? { block: s.block } : {}), components: s.components ?? [] }));
  return { scenes, blocks: scenes.filter((s) => s.block).length, components: scenes.reduce((n, s) => n + s.components.length, 0) };
}

/** "title card with grain overlay under lower third, then end card": the pieces in their order, what is on a scene and what is over it after it. */
export function listed(parts: { name: string; components: string[]; overlays?: string[] }[]): string {
  return parts
    .map((p) => {
      const on = p.components.length > 0 ? ` with ${p.components.map(plainName).join(" and ")}` : "";
      // A block laid over it is said as over and not with: it covers the scene, it is not part of it (HomeStudio#146).
      const over = p.overlays?.length ? ` under ${p.overlays.map(plainName).join(" and ")}` : "";
      return plainName(p.name) + on + over;
    })
    .join(", then ");
}

/**
 * Whether this composition can be saved as a formula, and if it cannot, why: the engine refuses a composition made
 * of no block and no component with a 400, so the sheet says so before the owner meets it.
 */
export type SaveState = { can: true; words: string } | { can: false; why: string };

export function saveState(detail: Pick<CompositionDetail, "shotsInOrder">): SaveState {
  const made = madeOf(detail);
  if (made.blocks === 0 && made.components === 0) {
    return {
      can: false,
      why: "Nothing here to save yet. A formula keeps the blocks and components a composition is made of, and a scene filmed or written by hand says neither. Put a block in the video from the Media rail, or apply a component to a scene, and it can be saved.",
    };
  }
  const parts = made.scenes.map((s) => ({ name: s.block ?? `a scene of its own (${s.slot})`, components: s.components }));
  return { can: true, words: listed(parts) };
}

/** The name as the store keeps it, the engine's own rule (`slug` in experiments.ts), so a name already taken can be seen before it is sent. */
export function formulaId(name: string): string | null {
  if (!/[a-z0-9]/i.test(name)) return null;
  const s = name
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return s === "" ? "none" : s;
}

/** The formula this name would be saved over, if it is saved already. */
export const takenBy = (name: string, formulas: readonly Formula[]): Formula | undefined => {
  const id = formulaId(name.trim());
  return id ? formulas.find((f) => f.id === id) : undefined;
};

/** One piece of a formula as it reads before it is applied: a block with the components on its scene, or components on a scene no block made. */
export interface FormulaPart {
  /** The registry's name: a block, or for components on a scene no block made, the second it plays at. */
  name: string;
  kind: "block" | "scene";
  /** Where it starts and how long it plays, in the cut the formula was read from. */
  at: number;
  seconds: number;
  components: string[];
  /** The blocks laid over it, by the registry's name, in the order the formula holds them (HomeStudio#146). */
  overlays: string[];
  /** How many variables it was given values for. */
  values: number;
  fit?: FormulaBlock["fit"];
}

/** A formula's applications gathered into the pieces it is made of: each component under the block it was applied to. */
export function partsOf(formula: Pick<Formula, "applications">): FormulaPart[] {
  const parts: FormulaPart[] = [];
  const byApplication = new Map<number, FormulaPart>();
  formula.applications.forEach((a, i) => {
    if (a.kind === "block") {
      const part: FormulaPart = { name: a.block, kind: "block", at: a.at, seconds: a.seconds, components: [], overlays: [], values: Object.keys(a.values ?? {}).length, ...(a.fit ? { fit: a.fit } : {}) };
      byApplication.set(i, part);
      parts.push(part);
      return;
    }
    // A component names the scene it was merged into and an overlay the scene it covers, both the same way: the piece is that scene's.
    const names = a.kind === "overlay" ? a.over : a.to;
    const onto = (part: FormulaPart) => (a.kind === "overlay" ? part.overlays : part.components).push(a.kind === "overlay" ? a.block : a.component);
    if ("application" in names) {
      const part = byApplication.get(names.application);
      if (part) {
        onto(part);
        return;
      }
    }
    const at = "at" in names ? names.at : 0;
    const seconds = "seconds" in names ? names.seconds : 0;
    // A scene no block made, found by the second it plays at: what is on it and over it is one piece.
    const same = parts.find((p) => p.kind === "scene" && p.at === at && p.seconds === seconds);
    if (same) onto(same);
    else {
      const part: FormulaPart = { name: `the scene at ${secondsSaid(at)}`, kind: "scene", at, seconds, components: [], overlays: [], values: 0 };
      onto(part);
      parts.push(part);
    }
  });
  return parts;
}

/** "title card with grain overlay, then end card": what a formula is made of, in a line, before anything is applied. */
export const formulaSentence = (formula: Pick<Formula, "applications">): string => listed(partsOf(formula));

/** The counts: "2 blocks and 1 component". */
export function formulaCounts(formula: Pick<Formula, "applications">): string {
  const blocks = formula.applications.filter((a) => a.kind === "block").length;
  const components = formula.applications.filter((a) => a.kind === "component").length;
  // An overlay is a block of the registry too, but counted apart: it is laid over a scene and does not become one.
  const overlays = formula.applications.filter((a) => a.kind === "overlay").length;
  return [blocks > 0 ? plural(blocks, "block") : null, components > 0 ? plural(components, "component") : null, overlays > 0 ? `${plural(overlays, "block")} over a scene` : null].filter(Boolean).join(" and ");
}

/** One part as a line of the expanded list: "title card at 0 s for 3 s, with grain overlay, 2 values". */
export function partSaid(part: FormulaPart): string {
  const where = part.kind === "block" ? ` at ${secondsSaid(part.at)} for ${secondsSaid(part.seconds)}` : "";
  const on = part.components.length > 0 ? `, with ${part.components.map(plainName).join(" and ")}` : "";
  const over = part.overlays.length > 0 ? `, under ${part.overlays.map(plainName).join(" and ")}` : "";
  const values = part.values > 0 ? `, ${plural(part.values, "value")} of its own` : "";
  const fit = part.fit ? `, fitted ${part.fit === "whole" ? "whole" : "to fill"}` : "";
  return `${plainName(part.name)}${where}${on}${over}${values}${fit}`;
}

/** How an application came out, for the colour and the weight it is given. */
export type AccountTone = "applied" | "settled" | "partly" | "none";

export interface Account {
  tone: AccountTone;
  /** The first line, said whole. */
  headline: string;
  /** What each step came to, in the formula's order. */
  lines: string[];
}

/** What one step came to, in a line. */
export function stepSaid(step: FormulaStep): string {
  const what = plainName(step.name);
  const on = step.slot ? ` ${step.slot}` : "";
  if (step.skipped) return `Left out ${what}: ${step.skipped}`;
  const did: string[] = [];
  if (step.placed) did.push(`put ${what} in the video as${on}`);
  if (step.applied) did.push(`applied ${what} to${on}`);
  // Over a scene and not on the cut: the same distinction the rail makes on a drop (HomeStudio#145).
  if (step.mounted) did.push(`laid ${what} over ${step.over ?? "the scene"}`);
  if (step.values && step.values.length > 0) did.push(`wrote ${step.values.join(", ")}${step.placed || step.applied ? "" : ` in ${what}${step.slot ? ` (${step.slot})` : ""}`}`);
  if (did.length > 0) return did.join(", ").replace(/^./, (c) => c.toUpperCase()) + ".";
  return `${what[0]!.toUpperCase()}${what.slice(1)} was there already${step.slot ? ` (${step.slot})` : ""}.`;
}

/**
 * What applying a formula came to, said from the engine's answer. `changed: false` is a real and good outcome,
 * not a failure: the composition already says what the formula says it is made of, so it reads as done, and the
 * only time it reads otherwise is when a piece could not be applied to this video at all (`skipped`).
 */
export function accountOf(answer: Pick<AppliedFormula, "formula" | "changed" | "steps">, composition: string): Account {
  const { formula, changed, steps } = answer;
  const lines = steps.map(stepSaid);
  const skipped = steps.filter((s) => s.skipped).length;
  if (!changed) {
    if (skipped === 0) {
      return { tone: "settled", headline: `Nothing to do: ${composition} already says what ${formula.name} says it is made of. Nothing was written and Undo has nothing new to take back.`, lines };
    }
    return {
      tone: "none",
      headline: `Nothing changed: ${plural(skipped, "piece")} of ${formula.name} could not be applied to this video${skipped === steps.length ? "" : ", and the rest was there already"}.`,
      lines,
    };
  }
  if (skipped > 0) {
    return { tone: "partly", headline: `Applied ${formula.name} to ${composition}, except ${plural(skipped, "piece")} this video has no place for. Undo takes back what went in, as one change.`, lines };
  }
  return { tone: "applied", headline: `Applied ${formula.name} to ${composition}. Undo takes it back as one change.`, lines };
}
