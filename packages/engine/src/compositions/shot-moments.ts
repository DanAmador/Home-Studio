import { readFile } from "node:fs/promises";
import type { DataRow } from "@homestudio/contract";
import type { Mark } from "@homestudio/contract/api";
import { briefOf } from "../brief";
import { shotFile } from "../shots";
import type { CompositionFolders } from "./record";
import { footageMomentsOf, recipeMomentsOf, type FootageMoment } from "./script";
import { linesOfRows, parseDataJs } from "./take-lines";

const readJson = async (file: string | null): Promise<unknown> => (file ? readFile(file, "utf8").then((t) => JSON.parse(t) as unknown, () => null) : null);
const r3 = (n: number) => Math.round(n * 1000) / 1000;

/**
 * A producer's shot's moments: its brief's and what its recipe knows of (`recipeMomentsOf`), ids that stay the same in a refilm.
 * `recipeOf` finds the recipe: the Script waits for a producer to describe it (`io.recipeOf`), a composition's read only briefly
 * (`io.recipeOfNow`), and without it the shot has its brief's moments alone.
 */
export async function shotMoments(io: CompositionFolders, producer: string, shot: string, recipeOf: CompositionFolders["recipeOf"] = io.recipeOf, held?: { name: string; slot: string }): Promise<FootageMoment[]> {
  const p = io.producerOf(producer);
  if (!p) return [];
  const [manifest, rows] = await Promise.all([readJson(await shotFile(p, shot, "manifest")), readJson(await shotFile(p, shot, "data"))]);
  // Its manifest gone, the composition's own copy of the film's data rows still says what was done (ticket 566).
  if (!manifest) return held ? rowMoments(io, held.name, held.slot, `${producer}/${shot}`) : [];
  const data = Array.isArray(rows) ? rows : [];
  const marks = await io.files.marks(producer, shot).catch(() => [] as Mark[]);
  const own = footageMomentsOf(briefOf({ producer, shot, manifest, rows: data, marks }));
  const m = manifest as { recipe?: unknown; parameters?: unknown; fps?: unknown };
  const recipe = await recipeOf(producer, m.recipe).catch(() => null);
  return recipe ? [...own, ...recipeMomentsOf(recipe, m, data as DataRow[])] : own;
}

/** The first event (an `event:` id, which a refilm keeps) inside the stretch of its film a clip plays. */
export function defaultSync(moments: FootageMoment[], el: { mediaStart: number; rate: number; duration: number }): string | null {
  const end = el.mediaStart + el.duration * el.rate;
  return moments.filter((x) => x.id.startsWith("event:") && x.at >= el.mediaStart - 1e-9 && x.at <= end + 1e-9).sort((a, b) => a.at - b.at)[0]?.id ?? null;
}

/** Where a clip cut on `sync` starts in a new film so the moment plays at the second it played in the old one. */
export function syncedMediaStart(oldMoments: FootageMoment[], newMoments: FootageMoment[], sync: string, mediaStart: number): { mediaStart: number; synced: boolean; note: string | null } {
  const was = oldMoments.find((x) => x.id === sync);
  const now = newMoments.find((x) => x.id === sync);
  if (!was || !now) return { mediaStart, synced: false, note: `The new film has no ${sync}, so its in-point stays.` };
  const next = r3(mediaStart + (now.at - was.at));
  if (next < 0) return { mediaStart: 0, synced: false, note: `${sync} comes ${(-next).toFixed(3)} s too early in the new film to keep its second; it plays from the film's start.` };
  return { mediaStart: next, synced: true, note: null };
}

/** A take's moments from its data rows alone: each action and each step, ids as a manifest's actions have them (`action:<verb>:<who>#n`). */
async function rowMoments(io: CompositionFolders, name: string, slot: string, file: string): Promise<FootageMoment[]> {
  const text = await io.store.readText(io.rel(name, `shots/${slot}/data.js`)).catch(() => null);
  const data = text ? parseDataJs(text) : null;
  if (!data) return [];
  const counted = new Map<string, number>();
  return linesOfRows(file, data).map((l): FootageMoment => {
    const verb = typeof l.data?.do === "string" ? l.data.do : "";
    const key = l.kind === "step" ? `step:${l.text}` : verb || l.who ? `action:${verb}:${l.who ?? ""}` : `action:${l.text}`;
    const n = (counted.get(key) ?? 0) + 1;
    counted.set(key, n);
    return { id: `${key}#${n}`, kind: l.kind === "step" ? "step" : "action", at: l.start, ...(l.end > l.start ? { end: l.end } : {}), text: l.text, lines: [l.id] };
  });
}
