// A saved experiment's cases as a grid. The experiment, its cases and its shots are what a real engine wrote and answers,
// on a throwaway store and producer folder: its own save route writes the experiment file this test reads.
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Experiment } from "@homestudio/contract";
import type { ExperimentCheck, FilmJob, ShotList } from "@homestudio/contract/api";
import { CaseGrid } from "./CaseGrid";
import { cellState, jobOfCase, tickKey, toFilm } from "./film";
import { caseGrid, defaultLayout, isGrid, tableOf, type CaseGridModel } from "./model";

/** The engine's own modules, loaded by path: the screens never import the engine, only this test does. */
const engineFile = (file: string) => path.resolve(import.meta.dirname, "../../../../../packages/engine", file);

/** Five values down the side, four across: twenty cases. */
const fiveByFour: Experiment = { recipe: "cover", fixed: { seconds: 4 }, axes: { speed: [1, 2, 3, 4, 5], size: ["s", "m", "l", "xl"] } };

interface Engine {
  app: { inject(o: { method: string; url: string; payload?: unknown }): Promise<{ statusCode: number; json(): unknown }> };
  close(): Promise<void>;
}
let engine: Engine;
let store: string;
let shots: string;
let project: string;
let saved: unknown;
let model: CaseGridModel;

beforeAll(async () => {
  const fixtures = (await import(/* @vite-ignore */ engineFile("test/fixtures.ts"))) as { makeProducer(): Promise<{ project: string; shots: string }>; makeStore(): Promise<string>; manifest(o?: Record<string, unknown>): unknown };
  const { resolveConfig } = (await import(/* @vite-ignore */ engineFile("src/config.ts"))) as { resolveConfig: (...a: unknown[]) => unknown };
  const { createEngine } = (await import(/* @vite-ignore */ engineFile("src/server.ts"))) as { createEngine(o: unknown): Promise<Engine> };
  const { FakeProducer } = (await import(/* @vite-ignore */ engineFile("test/fake-producer.ts"))) as { FakeProducer: new (...a: unknown[]) => unknown };
  ({ project, shots } = await fixtures.makeProducer());
  store = await fixtures.makeStore();
  const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: project, shotsDir: shots }] }, project, { HOMESTUDIO_FFMPEG: "homestudio-no-such-ffmpeg" });
  const fake = new FakeProducer({ active: 0, peak: 0, log: [] }, "t");
  engine = await createEngine({ config, adapters: { fake: { create: () => fake } }, commitOf: async () => "c0ffee" });

  // The engine's save route writes the experiment; the file it wrote is what the grid is read from.
  const answer = await engine.app.inject({ method: "POST", url: "/api/experiments", payload: { producer: "t", name: "grid", experiment: fiveByFour } });
  expect(answer.statusCode).toBe(200);
  saved = JSON.parse(await readFile(path.join(store, "producers", "t", "experiments", "grid.json"), "utf8"));

  // One case filmed: a shot folder as a film lands it, read back through the engine's shot list.
  const folder = path.join(shots, "grid", "speed-2-size-m");
  await mkdir(folder, { recursive: true });
  await writeFile(path.join(folder, "manifest.json"), JSON.stringify(fixtures.manifest({ recipe: "cover" })));
  await writeFile(path.join(folder, "clip.mp4"), "0123456789");

  const cases = (await engine.app.inject({ method: "GET", url: "/api/experiments/cases?producer=t&name=grid" })).json() as ExperimentCheck;
  const list = (await engine.app.inject({ method: "GET", url: "/api/shots?producer=t" })).json() as ShotList;
  model = caseGrid("grid", cases.cases, list.shots);
}, 60_000);

afterAll(async () => {
  await engine?.close();
  for (const dir of [store, project]) if (dir) await rm(dir, { recursive: true, force: true });
});

/** The grid as the page draws it, read as HTML (this file runs in Node, where the engine runs). */
const draw = (m: CaseGridModel) => renderToStaticMarkup(<CaseGrid producer="t" model={m} />);
const decode = (s: string) => s.replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/&#x27;/g, "'");
/** The text of each element `open` starts (one level deep: no nested tag of the same name). */
const texts = (html: string, open: RegExp) => [...html.matchAll(new RegExp(`${open.source}[^>]*>(.*?)</`, "g"))].map((m) => decode(m[1]!.replace(/<[^>]+>/g, "")));
/** Markup read as its words. */
const plain = (html: string) => html.replace(/<[^>]+>/g, "");
/** The inside of the cell of one case. */
const cellOf = (html: string, name: string) => decode(new RegExp(`<td[^>]*data-case="${name}"[^>]*>(.*?)</td>`).exec(html)?.[1] ?? "");

describe("a saved experiment as a grid of its cases", () => {
  it("reads the experiment file the engine's save route wrote", () => {
    expect(saved).toEqual(fiveByFour);
    expect(model.cases).toHaveLength(20);
    expect(isGrid(model)).toBe(true);
  });

  it("draws a 5 by 4 experiment as 20 cells, its headers the values it varies", () => {
    const html = draw(model);
    expect(html.match(/<td[^>]*data-case="/g)).toHaveLength(20);
    expect(texts(html, /<th scope="row"/)).toEqual(["1", "2", "3", "4", "5"]);
    expect(texts(html, /<th scope="col" data-col=/)).toEqual(["s", "m", "l", "xl"]);
    expect(plain(cellOf(html, "speed-5-size-xl"))).toBe("Not filmed");
  });

  it("shows a filmed cell's still, opening its shot, and Not filmed on a cell with no take", () => {
    const html = draw(model);
    const filmed = cellOf(html, "speed-2-size-m");
    expect(filmed).toContain('src="/api/shot/thumb?producer=t&id=grid%2Fspeed-2-size-m');
    expect(filmed).toContain('href="#/t/grid/speed-2-size-m"');
    expect(filmed).not.toContain("Not filmed");
    const unfilmed = cellOf(html, "speed-1-size-s");
    expect(unfilmed).not.toContain("<img");
    expect(plain(unfilmed)).toBe("Not filmed");
  });

  it("puts a third varied value in a filter above the table, at its first value by default", () => {
    const three = caseGrid(
      "three",
      ["a", "b"].flatMap((x) => [1, 2].flatMap((y) => [true, false].map((z) => ({ name: `x-${x}-y-${y}-z-${z}`, values: { x, y, z }, parameters: { x, y, z }, check: null })))),
      [],
    );
    expect(three.dims.map((d) => d.key)).toEqual(["x", "y", "z"]);
    const table = tableOf(three, defaultLayout(three));
    expect(table.filters.map((d) => d.key)).toEqual(["z"]);
    expect(table.shown.map((c) => c.name)).toEqual(["x-a-y-1-z-true", "x-a-y-2-z-true", "x-b-y-1-z-true", "x-b-y-2-z-true"]);
    expect(tableOf(three, { rows: "z", cols: "x", filter: { y: "2" } }).shown.map((c) => c.name)).toEqual(["x-a-y-2-z-true", "x-a-y-2-z-false", "x-b-y-2-z-true", "x-b-y-2-z-false"]);
    expect(draw(three)).toContain('aria-label="Filter z"');
  });

  it("is no grid when the cases vary one value only", () => {
    const one = caseGrid("one", [1, 2, 3].map((n) => ({ name: `n-${n}`, values: { n }, parameters: { n }, check: null })), []);
    expect(isGrid(one)).toBe(false);
  });

  it("shows the result and day the engine reads from each take's manifest", async () => {
    const fixtures = (await import(/* @vite-ignore */ engineFile("test/fixtures.ts"))) as { manifest(o?: Record<string, unknown>): unknown };
    for (const [name, result] of [["speed-1-size-s", { status: "worked", note: "Hit it" }], ["speed-4-size-xl", { status: "broke" }]] as const) {
      const folder = path.join(shots, "grid", name);
      await mkdir(folder, { recursive: true });
      await writeFile(path.join(folder, "manifest.json"), JSON.stringify(fixtures.manifest({ recipe: "cover", result })));
      await writeFile(path.join(folder, "clip.mp4"), "0123456789");
    }
    const cases = (await engine.app.inject({ method: "GET", url: "/api/experiments/cases?producer=t&name=grid" })).json() as ExperimentCheck;
    const list = (await engine.app.inject({ method: "GET", url: "/api/shots?producer=t" })).json() as ShotList;
    const html = draw(caseGrid("grid", cases.cases, list.shots));
    expect(cellOf(html, "speed-1-size-s")).toContain('data-result="worked"');
    expect(cellOf(html, "speed-1-size-s")).toContain('title="Hit it"');
    expect(plain(cellOf(html, "speed-1-size-s"))).toContain("Worked");
    expect(plain(cellOf(html, "speed-4-size-xl"))).toContain("Broke");
    // A take whose manifest names no result shows its day only.
    expect(cellOf(html, "speed-2-size-m")).not.toContain("data-result");
    expect(plain(cellOf(html, "speed-2-size-m"))).toMatch(/\d{4}-\d{2}-\d{2}/);
  });

  it("films a ticked case through the engine's films route, and finds its job in the queue the engine answers", async () => {
    const ticks = new Set([tickKey("grid", "speed-2-size-m"), tickKey("grid", "speed-3-size-l")]);
    const plan = toFilm(model, ticks, [], "t");
    // The filmed case has a current take: only the other is filmed.
    expect(plan.film.map((c) => c.name)).toEqual(["speed-3-size-l"]);
    const c = plan.film[0]!;
    // What Film sends (filmCase), as the engine's films route takes it.
    const queued = await engine.app.inject({ method: "POST", url: "/api/films", payload: { producer: "t", recipe: "cover", parameters: c.parameters, shot: tickKey("grid", c.name), requestedBy: "ui" } });
    expect(queued.statusCode).toBe(202);
    const jobs = (await engine.app.inject({ method: "GET", url: "/api/films" })).json() as FilmJob[];
    const found = jobOfCase(jobs, "t", "grid", c.name);
    expect(found?.parameters).toEqual({ seconds: 4, speed: 3, size: "l" });
    const state = cellState(found)!;
    expect(state.phase).toBe({ queued: "waiting", checking: "waiting", filming: "filming", done: "done" }[found!.state as string] ?? "failed");
    // While its film is live, Film doesn't queue the case again.
    if (state.phase === "waiting" || state.phase === "filming") expect(toFilm(model, ticks, jobs, "t").film).toEqual([]);
    expect(jobOfCase(jobs, "t", "grid", "speed-1-size-s")).toBeUndefined();
  });
});
