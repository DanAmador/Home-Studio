import type { Workflow, WorkflowValues } from "@homestudio/contract/api";
import { tickKey } from "./film";
import type { CaseGridModel, GridCase } from "./model";

/**
 * Make short: the ticked cells' latest takes, in the order they were ticked, sent as the list of shots a saved workflow of the
 * loaded configuration takes (the Game configuration's Short of takes), with the text it asks for (a title, a description).
 */

/** The workflow Make short starts: the first one people pick from that takes a list of shots, and the input it takes them on. */
export function shortWorkflowOf(workflows: readonly Workflow[] | undefined): { workflow: Workflow; shots: string } | null {
  for (const workflow of workflows ?? []) {
    if (workflow.hidden) continue;
    const shots = Object.entries(workflow.inputs ?? {}).find(([, kind]) => kind === "shots")?.[0];
    if (shots) return { workflow, shots };
  }
  return null;
}

/** The text inputs the workflow asks for besides its shots (`title`, `description`), each with its form's label. */
export function textInputsOf(workflow: Workflow): { key: string; label: string; example?: string }[] {
  return Object.entries(workflow.inputs ?? {})
    .filter(([, kind]) => kind === "text")
    .map(([key]) => {
      const form = workflow.form?.[key] ?? {};
      return { key, label: form.label ?? key, ...(form.example ? { example: form.example } : {}) };
    });
}

/** This grid's ticked cases in the order they were ticked: a tick of another experiment's grid is not one of them. */
export function tickedInOrder(model: CaseGridModel, ticks: Iterable<string>): GridCase[] {
  const byKey = new Map(model.cases.map((c) => [tickKey(model.experiment, c.name), c]));
  return [...ticks].map((k) => byKey.get(k)).filter((c): c is GridCase => c !== undefined);
}

/** The run's input: the ticked cases' latest takes in tick order, and the text typed; or the ticked cases that have no take. */
export function shortInput(
  shots: string,
  cases: readonly GridCase[],
  producer: string,
  texts: Record<string, string>,
): { input: WorkflowValues } | { unfilmed: string[] } {
  const unfilmed = cases.filter((c) => !c.shot).map((c) => c.name);
  if (unfilmed.length) return { unfilmed };
  return {
    input: {
      [shots]: cases.map((c) => ({ kind: "shots" as const, id: c.shot!.id, data: { producer, case: c.name } })),
      ...Object.fromEntries(Object.entries(texts).map(([key, text]) => [key, { kind: "text" as const, id: text }])),
    },
  };
}
