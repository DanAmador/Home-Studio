import path from "node:path";
import { describe, expect, it } from "vitest";
import { resolveConfig } from "../src/config";
import { newSite, SiteError, siteId, siteUrl } from "../src/sites";

describe("a website with no path in homestudio.config.json", () => {
  it("lives in the store: its folder is sites/<id>, its shots under it, its recipes in recipes/", () => {
    const c = resolveConfig({ store: "/s", producers: [{ id: "web", name: "Web", adapter: "browser", url: "https://example.com" }, { id: "a", adapter: "unity", path: "/tmp/a" }] }, "/r");
    expect(c.producers[0]).toMatchObject({
      id: "web",
      path: path.resolve("/s/sites/web"),
      shotsDir: path.resolve("/s/sites/web/shots"),
      stored: true,
      module: null,
      settings: { url: "https://example.com", recipes: "recipes/*.recipe.ts" },
    });
    expect(c.producers[1]).toMatchObject({ stored: false, path: path.resolve("/tmp/a") });
  });
});

describe("a site added by its URL", () => {
  it("is named by its host, without www, in lowercase letters, digits and dashes", () => {
    expect(siteId("https://graph.example.com")).toBe("graph-example-com");
    expect(siteId("https://www.Example.org/blog")).toBe("example-org");
    expect(siteId("http://localhost:4200")).toBe("localhost-4200");
  });

  it("keeps its URL without a trailing slash, query or fragment, and refuses what isn't a public web address", () => {
    expect(siteUrl("https://graph.example.com/")).toBe("https://graph.example.com");
    expect(siteUrl(" https://example.com/blog/?q=1#top ")).toBe("https://example.com/blog");
    for (const bad of ["ftp://example.com", "not a url", "https://me:secret@example.com"]) expect(() => siteUrl(bad), bad).toThrow(SiteError);
  });

  it("takes the id and name asked for, else its host's, and refuses an id that's malformed or taken", () => {
    const now = new Date("2026-10-06T12:00:00Z");
    expect(newSite({ url: "https://graph.example.com", id: "graph-example-site" }, new Set(["graph-example"]), now)).toEqual({
      id: "graph-example-site",
      name: "graph.example.com",
      url: "https://graph.example.com",
      addedAt: now.toISOString(),
    });
    expect(newSite({ url: "https://www.example.org", name: "Example" }, new Set(), now)).toMatchObject({ id: "example-org", name: "Example" });
    expect(() => newSite({ url: "https://example.org", id: "Not Ok" }, new Set())).toThrow(expect.objectContaining({ status: 400 }));
    expect(() => newSite({ url: "https://example.org", id: "t" }, new Set(["t"]))).toThrow(expect.objectContaining({ status: 409 }));
  });
});
