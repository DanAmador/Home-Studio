import { runHyperframes } from "./hyperframes-cli";
import type { CatalogItem, CatalogKind, CatalogQuery, CatalogSearch } from "@homestudio/contract/catalog";

/**
 * HyperFrames' registry catalog, read once: `hyperframes catalog --json` is a few hundred items
 * (448 on 2026-10-23) that do not change under a running engine, and it costs a second or three to
 * ask the CLI, so the engine asks once and keeps what it read for the life of the process. A new
 * HyperFrames pin is a new engine. Only a success is kept: a read that failed (no network on a cold
 * the CLI) is asked again by the next call rather than remembered as an empty catalog.
 */

const READ_TIMEOUT_MS = 2 * 60_000;

export class CatalogUnavailable extends Error {}

/** Asks HyperFrames for its catalog. Tests hand `Catalog` another, so none of them reaches the network. */
export type ReadCatalog = () => Promise<CatalogItem[]>;

/** The CLI's answer as items. Reads past any line printed before the array; drops an entry with no name or kind, and fills what it left out. */
export function parseCatalog(stdout: string): CatalogItem[] {
  const from = stdout.indexOf("[");
  const to = stdout.lastIndexOf("]");
  let raw: unknown;
  try {
    raw = JSON.parse(stdout.slice(from, to + 1));
  } catch {
    throw new CatalogUnavailable("HyperFrames' catalog did not answer with JSON.");
  }
  if (!Array.isArray(raw)) throw new CatalogUnavailable("HyperFrames' catalog did not answer with a list.");
  const items: CatalogItem[] = [];
  for (const entry of raw as Record<string, unknown>[]) {
    if (!entry || typeof entry.name !== "string" || (entry.type !== "block" && entry.type !== "component")) continue;
    const dim = entry.dimensions as { width?: unknown; height?: unknown } | undefined;
    const preview = entry.preview as { video?: unknown; poster?: unknown } | undefined;
    items.push({
      name: entry.name,
      type: entry.type,
      title: typeof entry.title === "string" ? entry.title : entry.name,
      description: typeof entry.description === "string" ? entry.description : "",
      tags: Array.isArray(entry.tags) ? entry.tags.filter((t): t is string => typeof t === "string") : [],
      ...(dim && typeof dim.width === "number" && typeof dim.height === "number" ? { dimensions: { width: dim.width, height: dim.height } } : {}),
      ...(typeof entry.duration === "number" ? { duration: entry.duration } : {}),
      ...(preview && (typeof preview.video === "string" || typeof preview.poster === "string")
        ? { preview: { ...(typeof preview.video === "string" ? { video: preview.video } : {}), ...(typeof preview.poster === "string" ? { poster: preview.poster } : {}) } }
        : {}),
    });
  }
  return items;
}

/** The real read: the CLI HomeStudio checks and renders with, so what is listed is what the engine can add. */
export const readCatalogFromCli: ReadCatalog = () =>
  new Promise((resolve, reject) => {
    runHyperframes(["catalog", "--json"], { timeout: READ_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) return reject(new CatalogUnavailable(`HyperFrames' catalog could not be read: ${stderr.trim().split("\n").pop() || error.message}`));
      try {
        resolve(parseCatalog(stdout));
      } catch (e) {
        reject(e);
      }
    });
  });

export class Catalog {
  private reading: Promise<CatalogItem[]> | undefined;
  /** How many times the read ran: a second search is served from memory when this stays at 1. */
  reads = 0;

  constructor(private readonly read: ReadCatalog = readCatalogFromCli) {}

  /** Every item, in the CLI's order. The first call reads; calls that come while it reads share it. */
  all(): Promise<CatalogItem[]> {
    if (!this.reading) {
      this.reads += 1;
      const reading = this.read();
      this.reading = reading;
      reading.catch(() => {
        if (this.reading === reading) this.reading = undefined;
      });
    }
    return this.reading;
  }

  async search(query: CatalogQuery = {}): Promise<CatalogSearch> {
    const items = await this.all();
    return { items: searchCatalog(items, query), total: items.length };
  }
}

const words = (text: string): string[] => text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

/** How well one word is in one field: a whole word of it, the start of a word, or inside one. A plural asked for finds its singular. */
function quality(field: string[], word: string): number {
  const forms = word.length > 3 && word.endsWith("s") ? [word, word.slice(0, -1)] : [word];
  let best = 0;
  for (const form of forms) {
    for (const token of field) {
      if (token === form) return 1;
      if (token.startsWith(form)) best = Math.max(best, 0.7);
      else if (token.includes(form)) best = Math.max(best, 0.4);
    }
  }
  return best;
}

/** What a field is worth: what an item is called says more about it than how it is described. */
const WEIGHT = { name: 10, title: 8, tags: 6, description: 2 } as const;

/**
 * Items that match the words, best first. Every word must be somewhere (name, title, tags or description),
 * so more words narrow, as a search box is expected to. An item scores, per word, the best field it is
 * in (a word's weight is its field's weight times how whole the match is), and the words add up. Then
 * the query as a whole gets a bonus when it is the item's name or title, or whole words of its name, so
 * the exact name "data-chart" beats a block that merely says "data" and "chart" in its description, and
 * "chart" ranks the item named chart above the many that only mention one. Only the best field counts
 * per word, not every field it is in, so a long description that repeats a word can't outrank an item
 * named for it. A tie keeps the CLI's order (`Array.prototype.sort` is stable), which is alphabetical,
 * and with no words nothing is ranked: the catalog's own order is the answer.
 */
export function searchCatalog(items: readonly CatalogItem[], query: CatalogQuery = {}): CatalogItem[] {
  const kind: CatalogKind | undefined = query.type;
  const tag = query.tag?.trim().toLowerCase();
  const asked = words(query.q ?? "");
  const pool = items.filter((item) => (!kind || item.type === kind) && (!tag || item.tags.some((t) => t.toLowerCase() === tag)));
  if (asked.length === 0) return pool;

  const slug = asked.join("-");
  const scored: { item: CatalogItem; score: number }[] = [];
  for (const item of pool) {
    const field = { name: words(item.name), title: words(item.title), tags: item.tags.flatMap(words), description: words(item.description) };
    let score = 0;
    let all = true;
    for (const word of asked) {
      let best = 0;
      for (const key of Object.keys(WEIGHT) as (keyof typeof WEIGHT)[]) best = Math.max(best, WEIGHT[key] * quality(field[key], word));
      if (best === 0) {
        all = false;
        break;
      }
      score += best;
    }
    if (!all) continue;
    const name = item.name.toLowerCase();
    if (name === slug) score += 100;
    else if (words(item.title).join("-") === slug) score += 80;
    else if (`-${name}-`.includes(`-${slug}-`)) score += 20;
    scored.push({ item, score });
  }
  return scored.sort((a, b) => b.score - a.score).map((s) => s.item);
}
