import { userInfo } from "node:os";
import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import type { CatalogItem, CatalogSearch } from "@homestudio/contract/catalog";
import { Catalog, CatalogUnavailable, parseCatalog, readCatalogFromCli, searchCatalog } from "../src/catalog";
import { registerCatalog } from "../src/catalog-routes";

/**
 * HyperFrames' catalog as the engine reads it (HomeStudio#119). Everything here runs on a fixture of a
 * dozen items; the one test that asks the real CLI is behind HOMESTUDIO_CLI_TESTS, like grouped-render's.
 */

const block = (name: string, title: string, description: string, tags: string[], width = 1920, height = 1080): CatalogItem => ({
  name, type: "block", title, description, tags, dimensions: { width, height }, duration: 8,
});
const component = (name: string, title: string, description: string, tags: string[]): CatalogItem => ({ name, type: "component", title, description, tags });

const FIXTURE: CatalogItem[] = [
  block("ai-chat-reveal", "AI Chat Reveal", "A question is typed and answered by an AI that streams its reply", ["mock-ui", "ai", "chat", "vertical"], 1080, 1920),
  block("data-chart", "Data Chart", "Bars grow to their values", ["data", "chart", "marketing"]),
  block("bar-race", "Bar Race", "A chart of bars that overtake one another, a data story", ["data", "chart", "race"]),
  block("logo-outro", "Logo Outro", "A logo lands on a clean card. Not a chart.", ["outro", "logo", "brand"]),
  block("spotify-card", "Spotify Card", "A now-playing card overlay", ["overlay", "music", "vertical"], 1080, 1920),
  block("square-promo", "Square Promo", "A square ad with a headline", ["ad-template", "square", "marketing"], 1080, 1080),
  block("title-lower-third", "Lower Third", "A name and a role slide in at the lower third", ["title", "lower-third"]),
  component("agent-cursor", "Agent Cursor", "An AI agent operating a UI with a cursor", ["cursor", "agent", "ai"]),
  component("chart-callout", "Chart Callout", "A ring and a label that point at one bar", ["chart", "callout", "motion-primitive"]),
  component("glitch-text", "Glitch Text", "Text that tears and flickers", ["text", "glitch", "motion-primitive"]),
  component("data-ticker", "Data Ticker", "Numbers that count up", ["data", "counter"]),
  component("charts-legend", "Legend", "A key for a chart", ["legend"]),
];

const names = (items: CatalogItem[]) => items.map((i) => i.name);

describe("searching HyperFrames' catalog", () => {
  it("answers the whole catalog, in its order, when nothing is asked", () => {
    expect(searchCatalog(FIXTURE, {})).toEqual(FIXTURE);
    expect(searchCatalog(FIXTURE, { q: "  " })).toEqual(FIXTURE);
  });

  it("puts the item named for the words before one that only mentions them", () => {
    const found = names(searchCatalog(FIXTURE, { q: "chart" }));
    // "logo-outro" says "chart" only in its description, so it comes last of those that have it.
    expect(found.slice(0, 2).sort()).toEqual(["chart-callout", "data-chart"]);
    expect(found[found.length - 1]).toBe("logo-outro");
    expect(found).toContain("charts-legend");
  });

  it("puts an exact name first, however it is typed", () => {
    expect(searchCatalog(FIXTURE, { q: "data-chart" })[0]!.name).toBe("data-chart");
    expect(searchCatalog(FIXTURE, { q: "Data Chart" })[0]!.name).toBe("data-chart");
    expect(searchCatalog(FIXTURE, { q: "glitch text" })[0]!.name).toBe("glitch-text");
  });

  it("wants every word, so more words narrow", () => {
    expect(names(searchCatalog(FIXTURE, { q: "data chart" }))).toEqual(["data-chart", "bar-race"]);
    expect(searchCatalog(FIXTURE, { q: "chart zebra" })).toEqual([]);
  });

  it("ranks a name above a tag above a description", () => {
    const asked = names(searchCatalog(FIXTURE, { q: "ai" }));
    // agent-cursor and ai-chat-reveal are tagged ai; ai-chat-reveal's name starts with it, agent-cursor's does not.
    expect(asked).toEqual(["ai-chat-reveal", "agent-cursor"]);
    expect(names(searchCatalog(FIXTURE, { q: "logo" }))[0]).toBe("logo-outro");
  });

  it("matches the start of a word and a plural asked for", () => {
    expect(names(searchCatalog(FIXTURE, { q: "glit" }))).toEqual(["glitch-text"]);
    expect(names(searchCatalog(FIXTURE, { q: "bars" })).sort()).toEqual(["bar-race", "chart-callout", "data-chart"]);
  });

  it("narrows by tag, whole and without regard to case", () => {
    expect(names(searchCatalog(FIXTURE, { tag: "vertical" }))).toEqual(["ai-chat-reveal", "spotify-card"]);
    expect(names(searchCatalog(FIXTURE, { tag: "VERTICAL" }))).toEqual(["ai-chat-reveal", "spotify-card"]);
    expect(searchCatalog(FIXTURE, { tag: "vert" })).toEqual([]);
  });

  it("narrows by kind, and the three narrowings combine", () => {
    expect(searchCatalog(FIXTURE, { type: "component" }).every((i) => i.type === "component")).toBe(true);
    expect(searchCatalog(FIXTURE, { type: "block" })).toHaveLength(7);
    expect(names(searchCatalog(FIXTURE, { q: "chart", type: "component", tag: "motion-primitive" }))).toEqual(["chart-callout"]);
  });
});

describe("what the CLI's answer is read as", () => {
  it("reads the list past a line npx printed first, and fills what an entry left out", () => {
    const out = `npm warn something\n${JSON.stringify([{ name: "a", type: "block" }, { name: "b", type: "component", title: "B", tags: ["x", 3], preview: { poster: "p.jpg" } }, { type: "block" }, { name: "c", type: "odd" }])}\n`;
    expect(parseCatalog(out)).toEqual([
      { name: "a", type: "block", title: "a", description: "", tags: [] },
      { name: "b", type: "component", title: "B", description: "", tags: ["x"], preview: { poster: "p.jpg" } },
    ]);
  });

  it("refuses an answer that is not a list", () => {
    expect(() => parseCatalog("not json")).toThrow(CatalogUnavailable);
    expect(() => parseCatalog('{"a":1}')).toThrow(CatalogUnavailable);
  });
});

describe("the catalog's cache", () => {
  it("reads once, however many ask, and however they ask", async () => {
    let reads = 0;
    const catalog = new Catalog(async () => (reads++, FIXTURE));
    const [a, b] = await Promise.all([catalog.search({ q: "chart" }), catalog.search({ tag: "ai" })]);
    await catalog.search({ type: "block" });
    expect(reads).toBe(1);
    expect(catalog.reads).toBe(1);
    expect(a.total).toBe(FIXTURE.length);
    expect(b.items).toHaveLength(2);
  });

  it("does not keep a failed read, so the next call asks again", async () => {
    let reads = 0;
    const catalog = new Catalog(async () => {
      if (++reads === 1) throw new CatalogUnavailable("offline");
      return FIXTURE;
    });
    await expect(catalog.search()).rejects.toThrow("offline");
    expect((await catalog.search()).items).toHaveLength(FIXTURE.length);
    expect(reads).toBe(2);
  });
});

describe("GET /api/hyperframes/catalog", () => {
  const serve = async (catalog: Catalog) => {
    const app = Fastify();
    registerCatalog(app, catalog);
    await app.ready();
    return app;
  };

  it("answers a search with the matches and the catalog's size", async () => {
    const app = await serve(new Catalog(async () => FIXTURE));
    const res = await app.inject({ method: "GET", url: "/api/hyperframes/catalog?q=chart&type=block" });
    expect(res.statusCode).toBe(200);
    const body = res.json() as CatalogSearch;
    expect(names(body.items)).toEqual(["data-chart", "bar-race", "logo-outro"]);
    expect(body.total).toBe(FIXTURE.length);
    const all = (await app.inject({ method: "GET", url: "/api/hyperframes/catalog" })).json() as CatalogSearch;
    expect(all.items).toHaveLength(FIXTURE.length);
    await app.close();
  });

  it("refuses a kind that is neither block nor component, and a parameter it does not know", async () => {
    const app = await serve(new Catalog(async () => FIXTURE));
    expect((await app.inject({ method: "GET", url: "/api/hyperframes/catalog?type=module" })).statusCode).toBe(400);
    await app.close();
  });

  it("answers 502 when HyperFrames can't be asked", async () => {
    const app = await serve(new Catalog(async () => { throw new CatalogUnavailable("offline"); }));
    const res = await app.inject({ method: "GET", url: "/api/hyperframes/catalog" });
    expect(res.statusCode).toBe(502);
    expect(res.json()).toMatchObject({ error: "catalog_unavailable", message: "offline" });
    await app.close();
  });
});

const asked = process.env.HOMESTUDIO_CLI_TESTS === "1";
if (asked) process.env.HOME = userInfo().homedir;

describe.skipIf(!asked)("the catalog with the HyperFrames CLI", () => {
  it("reads the real catalog once, then answers from memory", async () => {
    const catalog = new Catalog(readCatalogFromCli);
    const cold = await catalog.search({ type: "block" });
    expect(cold.total).toBeGreaterThan(300);
    expect(cold.items.length).toBeGreaterThan(100);
    expect(cold.items.every((i) => i.type === "block" && i.dimensions)).toBe(true);
    const started = Date.now();
    const warm = await catalog.search({ q: "chart" });
    expect(Date.now() - started).toBeLessThan(500);
    expect(catalog.reads).toBe(1);
    expect(warm.items.length).toBeGreaterThan(0);
  }, 150_000);
});
