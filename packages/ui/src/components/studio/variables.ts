import type { Experiment, ParameterSpec } from "@homestudio/contract";
import type { VariableValue } from "@homestudio/contract/api";
import { declares, toVariable } from "@homestudio/contract/variables";

/**
 * A scene's case as HyperFrames variables. What makes them lives in the contract, so the engine writes a scene's
 * variables from its case when it's added (spec Goal 16); the studio's own reads of them follow.
 */
export { caseValues, declarationOf, declares, fromVariable, linkOf, toVariable } from "@homestudio/contract/variables";

/** The variables whose scene value isn't its case's: what saving the case would change. */
export function differences(specs: ParameterSpec[], scene: Record<string, VariableValue>, caseVals: Record<string, unknown>): string[] {
  return specs.filter((s) => declares(s) && s.name in scene && String(scene[s.name]) !== String(toVariable(s, caseVals[s.name] ?? s.default))).map((s) => s.name);
}

/** The experiment with one case's values changed: what's saved before filming the case again. */
export function withCaseValues(experiment: Experiment, caseName: string, changed: Record<string, unknown>): Experiment {
  return { ...experiment, cases: (experiment.cases ?? []).map((c) => (c.name === caseName ? { ...c, set: { ...c.set, ...changed } } : c)) } as Experiment;
}
