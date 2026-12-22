import type { CutProvenance, Workflow, WorkflowValue, WorkflowValues } from "@homestudio/contract/api";
import { RunStart } from "./RunStart";

/**
 * The composition bound to a workflow's inputs (386): a composition input takes it; a cut input takes it only when it is a cut
 * promoted from a range of its source (the range is the cut, `data.source` the source), as a plain composition is no range;
 * or (415) the ranges of it ticked in its Export panel, one item each.
 */
export const compositionInputs = (inputs: Record<string, string> | undefined, name: string, cut?: CutProvenance | null, ranges: readonly { id: string; name: string }[] = []): WorkflowValues =>
  Object.fromEntries(
    Object.entries(inputs ?? {}).flatMap(([input, kind]): [string, WorkflowValue | WorkflowValue[]][] =>
      kind === "composition"
        ? [[input, { kind, id: name }]]
        : kind === "cut" && ranges.length > 0
          ? [[input, ranges.map((r) => ({ kind, id: r.id, data: { source: name, name: r.name } }))]]
          : kind === "cut" && cut?.source.cut
            ? [[input, { kind, id: cut.source.cut, data: { source: cut.source.source } }]]
            : [],
    ),
  );

/** Whether the workflow can be started on this composition at all: it takes a composition, or a cut and this is one (or ranges of it are ticked). */
export const takes = (w: Workflow, cut?: CutProvenance | null, ranges: readonly unknown[] = []) =>
  Object.values(w.inputs ?? {}).some((kind) => kind === "composition" || (kind === "cut" && (!!cut?.source.cut || ranges.length > 0)));

/** "Run a workflow on it" (386): the one Run picker (499), held to the workflows that take this composition, with it already in. */
export function RunOnComposition({ name, title, cut, open, onOpenChange }: { name: string; title: string; cut?: CutProvenance | null; open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <RunStart
      title={`Run a workflow on ${title}`}
      about="Pick one. Its Run sheet opens with this composition already in."
      fits={(w) => takes(w, cut)}
      inputOf={(w) => compositionInputs(w.inputs, name, cut)}
      empty="No workflow takes a composition yet."
      open={open}
      onOpenChange={onOpenChange}
    />
  );
}
