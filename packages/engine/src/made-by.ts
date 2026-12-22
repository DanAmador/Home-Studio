import type { MadeBy } from "@homestudio/contract/api";
import { type EditEntry, type Editing, editing, type RunAt } from "./compositions/edits";
import { TOOL_HEADER } from "./operations";

/**
 * What made a thing (gig-stress-test 352): one MadeBy, taken once per request. The engine's request hook sets `editing`
 * from two headers: none is the person on a page, `x-homestudio-tool` is Claude through that MCP tool, and with it
 * `x-homestudio-run` (the conductor's calls, `runHeader`) is a workflow run's item. Every writer that keeps who made
 * something calls `madeByNow`; the edit log keeps its own words (`EditBy`), read as a MadeBy by `madeByOfEdit`.
 */

/** The run's item a conductor call is made for: `{ run, item, node, workflow, promptHash }` as URI-encoded JSON. */
export const RUN_HEADER = "x-homestudio-run";

export const runHeader = (at: RunAt): string => encodeURIComponent(JSON.stringify(at));

/** The run's item a header names; null for none, or one that isn't a run's. */
export function runOfHeader(value: unknown): RunAt | null {
  if (typeof value !== "string" || !value) return null;
  try {
    const o = JSON.parse(decodeURIComponent(value)) as Record<string, unknown>;
    if (!o || typeof o.run !== "string" || !o.run) return null;
    return Object.fromEntries(["run", "item", "node", "workflow", "promptHash"].flatMap((k) => (typeof o[k] === "string" && o[k] ? [[k, o[k]]] : []))) as RunAt;
  } catch {
    return null;
  }
}

/** Who a request is by, from its headers: what the request hook keeps for its length. */
export function editingOf(headers: Record<string, string | string[] | undefined>): Editing {
  const tool = headers[TOOL_HEADER];
  if (typeof tool !== "string" || !tool) return { by: "studio" };
  const run = runOfHeader(headers[RUN_HEADER]);
  return run ? { by: "run", tool, ...run } : { by: "agent", tool };
}

const kept = <T extends object>(o: T): Partial<T> => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== "")) as Partial<T>;

/** A MadeBy of who is editing (and the drawer's turn, when one runs), at `at`. */
function madeByOfEditing(who: Editing, at: string, turn?: number | null): MadeBy {
  switch (who.by) {
    case "studio":
      return { by: "person", at };
    case "agent":
    case "claude":
      return { by: "claude", at, ...kept({ tool: who.tool, turn: turn ?? undefined }) };
    case "run":
      return { by: "run", at, ...kept({ tool: who.tool, run: who.run, item: who.item, node: who.node, workflow: who.workflow, promptHash: who.promptHash }) };
    default:
      return { by: who.by, at };
  }
}

/** What is making something now: the request's maker; outside a request, the engine on its own (an arrival's prep, a run's own bookkeeping). */
export function madeByNow(at: Date = new Date()): MadeBy {
  const who = editing.getStore();
  return who ? madeByOfEditing(who, at.toISOString()) : { by: "engine", at: at.toISOString() };
}

/** An edit-log entry read as a MadeBy: the composition's first entry is what made it (352 R5). */
export function madeByOfEdit(entry: Pick<EditEntry, "at" | "by" | "tool" | "turn" | "run" | "item" | "node" | "promptHash">): MadeBy {
  return madeByOfEditing({ by: entry.by === "agent" && entry.turn !== undefined ? "claude" : entry.by, ...kept({ tool: entry.tool, run: entry.run, item: entry.item, node: entry.node, promptHash: entry.promptHash }) }, entry.at, entry.turn);
}
