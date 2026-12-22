import type { PrepModuleManifest } from "@homestudio/contract/prep";
import type { Candidate, CatalogView } from "./catalog";

/**
 * How a capability becomes one module (ticket 153): the step's `use` pin (which never falls back), then the config's
 * `prep.prefer[capability]` (the owner's override per machine, the first that can run wins), then `priority`
 * (highest first), then id. A module whose `requires` fail here is passed over, and says why.
 */
export interface Resolution {
  capability: string;
  /** The module chosen; null when none could be. */
  module: PrepModuleManifest | null;
  dir: string | null;
  /** How the choice was made, or why there is none: "people-boxes.vision: first that runs here (darwin arm64, metal)". */
  why: string;
  passedOver: { module: string; why: string }[];
  /** `chosen`; `unavailable` (nothing runs here, which does not fail a prep); `pin-failed` (the step pinned a module that can't run, which does). */
  outcome: "chosen" | "unavailable" | "pin-failed";
}

export interface ResolveOptions {
  /** The step's `use`. */
  use?: string;
  /** The config's order for this capability. */
  prefer?: string[];
  /** Where requirements were asked ("darwin arm64, metal"), for the `why`. */
  where?: string;
}

export function resolveCapability(candidates: readonly Candidate[], capability: string, options: ResolveOptions = {}): Resolution {
  const { use, prefer = [], where = "this machine" } = options;
  const pool = candidates.filter((c) => c.manifest.capability === capability);
  const notRun = (c: Candidate) => ({ module: c.manifest.id, why: `can't run here: ${c.runs.ok ? "" : c.runs.why}` });

  if (use !== undefined) {
    const pinned = pool.find((c) => c.manifest.id === use);
    const others = pool.filter((c) => c !== pinned).map((c) => ({ module: c.manifest.id, why: `the step pins ${use}` }));
    if (!pinned) {
      const known = pool.map((c) => c.manifest.id).join(", ");
      return { capability, module: null, dir: null, outcome: "pin-failed", passedOver: others, why: `The step pins ${use}, which isn't an installed ${capability} module${known ? ` (there are ${known})` : ""}.` };
    }
    if (!pinned.runs.ok) return { capability, module: null, dir: null, outcome: "pin-failed", passedOver: others, why: `The step pins ${use}, which can't run here: ${pinned.runs.why}.` };
    return { capability, module: pinned.manifest, dir: pinned.dir, outcome: "chosen", passedOver: others, why: `${use}: pinned by the step` };
  }

  if (pool.length === 0) return { capability, module: null, dir: null, outcome: "unavailable", passedOver: [], why: `No installed module computes "${capability}".` };

  // The owner's order first (as far as it names this capability's modules), then priority, then id.
  const rank = (c: Candidate) => {
    const at = prefer.indexOf(c.manifest.id);
    return at < 0 ? prefer.length : at;
  };
  const ordered = [...pool].sort((a, b) => rank(a) - rank(b) || b.manifest.priority - a.manifest.priority || a.manifest.id.localeCompare(b.manifest.id));
  const chosen = ordered.find((c) => c.runs.ok);
  if (!chosen) {
    return { capability, module: null, dir: null, outcome: "unavailable", passedOver: ordered.map(notRun), why: `No ${capability} module can run here: ${ordered.map((c) => `${c.manifest.id} ${c.runs.ok ? "" : c.runs.why}`).join("; ")}.` };
  }
  const preferred = prefer.includes(chosen.manifest.id);
  const passedOver = ordered
    .filter((c) => c !== chosen)
    .map((c) => {
      if (!c.runs.ok) return notRun(c);
      if (preferred && !prefer.includes(c.manifest.id)) return { module: c.manifest.id, why: `not preferred: the config prefers ${chosen.manifest.id}` };
      if (preferred) return { module: c.manifest.id, why: `after ${chosen.manifest.id} in the config's prefer list` };
      if (c.manifest.priority < chosen.manifest.priority) return { module: c.manifest.id, why: `lower priority (${c.manifest.priority} against ${chosen.manifest.priority})` };
      return { module: c.manifest.id, why: `same priority as ${chosen.manifest.id}, which sorts first` };
    });
  const how = preferred ? `first in the config's prefer list that runs here (${where})` : pool.length === 1 ? `the only one, and it runs here (${where})` : `first that runs here (${where})`;
  return { capability, module: chosen.manifest, dir: chosen.dir, outcome: "chosen", passedOver, why: `${chosen.manifest.id}: ${how}` };
}

/** A catalog view over a plain list, for planning without a scan. */
export function viewOf(candidates: readonly Candidate[], where = "this machine"): CatalogView {
  return {
    candidates: (capability) => candidates.filter((c) => c.manifest.capability === capability),
    capabilities: () => [...new Set(candidates.map((c) => c.manifest.capability))].sort(),
    where,
  };
}
