import { mkdtemp, readFile, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ShotManifest } from "@homestudio/contract";
import { BrowserProducer } from "../src";
import { serveSite } from "./site";

const here = path.dirname(fileURLToPath(import.meta.url));
/** A producer with a provider and two saved films (`homestudio/films/*.film.json`). */
const root = path.join(here, "fixtures/provided");
const FILMS = "homestudio/films/*.film.json";

let url: string;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ url, close } = await serveSite());
});
afterAll(() => close());

const withFilms = (films?: string, dir = root) => new BrowserProducer("provided", dir, { url, ...(films ? { films } : {}) });

describe("saved route films", () => {
  it("are recipes named after their files, beside the producer's own and the built-ins", async () => {
    const d = await withFilms(FILMS).describe();
    expect(d.recipes.map((r) => r.name).sort()).toEqual(["look-at-steps", "page", "picked", "route", "save-a-name", "viewed"]);
    const saved = d.recipes.find((r) => r.name === "save-a-name")!;
    expect(saved.parameters.map((p) => p.name)).toEqual(["schedule", "start", "user"]);
    expect(saved.parameters.find((p) => p.name === "schedule")!.default).toEqual([{ t: 0.1, who: "page", do: "save-name", name: "Grace" }]);
    expect(saved.parameters.find((p) => p.name === "start")!.default).toEqual({ place: "form" });
    expect(saved.parameters.find((p) => p.name === "user")!.default).toBe("Grace");
    expect(d.recipes.find((r) => r.name === "look-at-steps")!.about).toBe("Looks at the steps.");
  });

  it("are not listed without the setting", async () => {
    const d = await withFilms().describe();
    expect(d.recipes.map((r) => r.name)).not.toContain("save-a-name");
  });

  it("check with no parameters is ok, and refuses a verb the provider hasn't", async () => {
    const p = withFilms(FILMS);
    expect(await p.check({ recipe: "save-a-name", parameters: {} })).toEqual({ ok: true, problems: [] });
    expect(await p.check({ recipe: "look-at-steps", parameters: {} })).toEqual({ ok: true, problems: [] });
    const bad = await p.check({ recipe: "save-a-name", parameters: { schedule: [{ t: 0, do: "no-such-verb" }] } });
    expect(bad.ok).toBe(false);
  });

  it("are filmed as the route recipe plays their schedule", async () => {
    const folder = path.join(await mkdtemp(path.join(tmpdir(), "hs-films-")), "shots", "save-a-name-1");
    const outcome = await withFilms(FILMS).film({ recipe: "save-a-name", parameters: {}, folder });
    expect(outcome, JSON.stringify(outcome)).toMatchObject({ state: "done", folder });
    const manifest = JSON.parse(await readFile(path.join(folder, "manifest.json"), "utf8")) as ShotManifest;
    expect(manifest.actions).toMatchObject([{ do: "save-name", who: "page" }]);
  });

  it("leave out a film that doesn't read, and say so, keeping the rest", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "hs-films-bad-"));
    await mkdir(path.join(dir, "films"));
    await writeFile(path.join(dir, "films/no-schedule.film.json"), "{}");
    await writeFile(path.join(dir, "films/Bad Name.film.json"), '{"schedule":[]}');
    await writeFile(path.join(dir, "films/ok.film.json"), '{"schedule":[]}');
    await mkdir(path.join(dir, "homestudio"));
    await writeFile(path.join(dir, "homestudio/provider.ts"), 'export default { places: [{ id: "home", title: "Home", route: "/" }], verbs: {} };\n');
    const d = await withFilms("films/*.film.json", dir).describe();
    expect(d.recipes.map((r) => r.name).sort()).toEqual(["ok", "page", "route"]);
  });
});
