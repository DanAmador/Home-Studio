import { leavesOf } from "@homestudio/contract/scenes";
import type { CompositionRole } from "@homestudio/contract/api";
import { cutOf } from "./about";
import type { CompositionRecord } from "./record";

/**
 * What a composition is in its project: the role it was stored with; else, for an older one, a copy when it was detached from a
 * cut (`meta:source` names the span), a show when it holds cuts (`cuts.json`) or every scene plays one recording, else a film.
 */
export function roleOf(record: Pick<CompositionRecord, "role" | "shots">, meta: Record<string, string>, hasCuts: boolean): CompositionRole {
  if (record.role) return record.role;
  if (cutOf(meta)) return "copy";
  if (hasCuts) return "show";
  const leaves = leavesOf(record.shots);
  if (leaves.length > 0 && leaves.every((l) => l.scene.recording && l.scene.recording === leaves[0]!.scene.recording)) return "show";
  return "film";
}
