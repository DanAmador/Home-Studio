import { StoreError, type Store } from "./store";

/**
 * Websites added by their URL in the studio (+ Website, HomeStudio#60), kept in the store's
 * `sites.json`. Each is a producer with no folder of its own: its recipes and shots live in the
 * store under `sites/<id>/`. `homestudio.config.json` stays the owner's, hand-written.
 */

export interface SiteEntry {
  id: string;
  name: string;
  /** Where the site answers, without a trailing slash. */
  url: string;
  addedAt: string;
}

export const SITES = "sites.json";
/** What the store's git leaves out of a site's folder: its footage. */
export const SITE_SHOTS_IGNORED = "sites/*/shots/";
const ID = /^[a-z0-9][a-z0-9-]*$/;
const ANSWER_MS = 10_000;

export class SiteError extends Error {
  constructor(
    readonly status: 400 | 409 | 422,
    message: string,
  ) {
    super(message);
  }
}

/** A site's id from its URL: its host (and port), without www, in lowercase letters, digits and dashes. */
export function siteId(url: string): string {
  const { hostname, port } = new URL(url);
  return `${hostname.replace(/^www\./i, "")}${port ? `-${port}` : ""}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** The site's URL as it's kept: http or https, its path without a trailing slash, no query or fragment. */
export function siteUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new SiteError(400, `"${raw}" isn't a web address. Paste one such as https://example.com.`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new SiteError(400, `A website's address starts with http:// or https://, not ${url.protocol}//.`);
  if (url.username || url.password) throw new SiteError(400, "A website's address can't carry a sign-in. Public pages only; a site behind one is a producer with a path whose recipe signs in.");
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

/** The site as asked for, its id and name filled in, or why it can't be added. `taken` holds every producer's id. */
export function newSite(request: { url: string; name?: string; id?: string }, taken: ReadonlySet<string>, now = new Date()): SiteEntry {
  const url = siteUrl(request.url);
  const id = request.id?.trim() || siteId(url);
  if (!ID.test(id)) throw new SiteError(400, `A site's id is lowercase letters, digits and dashes, such as ${siteId(url) || "my-site"}; not "${id}".`);
  if (taken.has(id)) throw new SiteError(409, `There's a producer called "${id}" already. Give this site an id of its own.`);
  const name = request.name?.trim() || new URL(url).host.replace(/^www\./i, "");
  return { id, name, url, addedAt: now.toISOString() };
}

/** Null when the site answers below 400, or why it doesn't, in words. */
export async function whyNoAnswer(url: string, timeoutMs = ANSWER_MS): Promise<string | null> {
  try {
    const res = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(timeoutMs), headers: { accept: "text/html,*/*" } });
    await res.body?.cancel().catch(() => undefined);
    return res.status < 400 ? null : `${url} answers ${res.status}${res.statusText ? ` ${res.statusText}` : ""}.`;
  } catch (error) {
    const cause = error instanceof Error ? ((error.cause as Error | undefined)?.message ?? error.message) : String(error);
    return `${url} doesn't answer: ${cause}`;
  }
}

/** The store's sites.json. */
export class Sites {
  constructor(private readonly store: Store) {}

  async list(): Promise<SiteEntry[]> {
    const file = await this.store.readJson<{ version?: unknown; sites?: unknown }>(SITES);
    if (file === null) return [];
    if (file.version !== 1 || !Array.isArray(file.sites)) throw new StoreError(`${this.store.path(SITES)} isn't a version 1 sites file. Move it aside to start with no websites of the store's.`);
    return (file.sites as SiteEntry[]).filter((s) => typeof s?.id === "string" && ID.test(s.id) && typeof s.url === "string");
  }

  /** Adds the site, its folder's footage out of git, and commits. */
  async add(site: SiteEntry): Promise<void> {
    await this.store.ignore(SITE_SHOTS_IGNORED);
    const sites = [...(await this.list()).filter((s) => s.id !== site.id), site];
    await this.store.writeJson(SITES, { version: 1, sites });
  }
}
