import type { CallTool, Ref } from "../nodes";

/**
 * Where a cut starts and ends in its source's seconds, read from the source's cuts as the step runs, so an edge moved since the cut was
 * marked holds for every step after it. A cut no longer on its source (an old run's value) falls back to the `from` and `to` that
 * value still holds; with neither, it is an error.
 */
export async function cutSpan(cut: Ref, call: CallTool): Promise<{ from: number; to: number }> {
  const source = cut.data?.source;
  if (typeof source !== "string" || source === "") throw new Error(`The cut ${cut.id} names no source composition.`);
  const answer = (await call("cuts", { name: source })) as { ranges?: { id: string; from: number; to: number }[] } | null;
  const live = answer?.ranges?.find((r) => r.id === cut.id);
  if (live) return { from: live.from, to: live.to };
  const { from, to } = cut.data ?? {};
  if (typeof from === "number" && typeof to === "number") return { from, to };
  throw new Error(`The cut ${cut.id} is no longer on ${source}.`);
}
