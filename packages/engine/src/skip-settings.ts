import type { Parameters, Problem } from "@homestudio/contract";

const GONE = Symbol("gone");

/** The id a catalog problem names, quoted in its message: `no item tagged holdable has the id 'Revolver'.` */
const idIn = (message: string): string | null => [...message.matchAll(/'([^']+)'/g)].pop()?.[1] ?? null;

/**
 * A value with every use of `id` taken out: a list loses the entries that are it (or an object naming it,
 * such as a hold `{ item: "Revolver" }`), an object loses the lists' entries, and an old `A+B` string loses
 * that segment. `GONE` when the whole value was it.
 */
function without(value: unknown, id: string): unknown {
  if (typeof value === "string") {
    if (value === id) return GONE;
    if (value.includes("+")) {
      const kept = value.split("+").filter((s) => s !== id);
      return kept.length === 0 ? GONE : kept.join("+");
    }
    return value;
  }
  if (Array.isArray(value)) return value.map((v) => without(v, id)).filter((v) => v !== GONE);
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.some(([, v]) => v === id)) return GONE;
    return Object.fromEntries(entries.map(([k, v]) => [k, without(v, id)]).filter(([, v]) => v !== GONE));
  }
  return value;
}

/**
 * Settings check refused, left out so the rest can still be filmed: an id the producer no longer has
 * (an item, a card) is taken out of the setting that names it, and a setting check refuses for anything
 * else falls back to the recipe's default. Null when a problem names no setting (an unknown recipe, say):
 * nothing can be left out to film it.
 */
export function skipRefusedSettings(parameters: Parameters, problems: Problem[]): { parameters: Parameters; skipped: Problem[] } | null {
  if (problems.length === 0 || problems.some((p) => !p.parameter)) return null;
  const next: Record<string, unknown> = { ...parameters };
  for (const p of problems) {
    const name = p.parameter!;
    if (!(name in next)) continue;
    const id = idIn(p.message);
    const kept = id === null ? GONE : without(next[name], id);
    // An id an earlier problem already took out (a card on a hold that went) leaves the setting as it is.
    if (kept === GONE || (id !== null && JSON.stringify(kept) === JSON.stringify(next[name]) && !JSON.stringify(next[name]).includes(id))) {
      if (kept === GONE) delete next[name];
      continue;
    }
    if (JSON.stringify(kept) === JSON.stringify(next[name])) delete next[name];
    else next[name] = kept;
  }
  // Nothing changed: leaving out more wouldn't make check say yes.
  if (JSON.stringify(next) === JSON.stringify(parameters)) return null;
  return { parameters: next as Parameters, skipped: problems };
}
