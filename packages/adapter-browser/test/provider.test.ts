import { existsSync } from "node:fs";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { ShotManifest } from "@homestudio/contract";
import type { WebDataRow, WebProvider } from "@homestudio/contract/browser";
import type { Page } from "playwright-core";
import { whyInvalid } from "@homestudio/engine";
import { BrowserProducer } from "../src";
import { ACTION_TYPE, actionTypeOf, fromPerformance, type FoldHook, type Performance } from "../src/performance";
import { catalogOf, defaultStart, fillRoute, lastLearned, LEARNED_FILE, learnCatalog, routeRecipe, urlOf, withProvider } from "../src/provider";
import type { AnyRecipe } from "../src/recipes";
import { serveSite } from "./site";

const here = path.dirname(fileURLToPath(import.meta.url));
/** A producer with a provider beside its recipes: two places, a helper verb, a command verb, its state and a catalog. */
const root = path.join(here, "fixtures/provided");

let url: string;
let close: () => Promise<void>;

beforeAll(async () => {
  ({ url, close } = await serveSite());
});
afterAll(() => close());

const provided = (shotsDir?: string) => new BrowserProducer("provided", root, { url }, shotsDir ? { shotsDir } : {});

const film = async (recipe: string, parameters: Record<string, unknown>) => {
  const folder = path.join(await mkdtemp(path.join(tmpdir(), "hs-provided-")), "shots", `${recipe}-1`);
  const outcome = await provided().film({ recipe, parameters, folder });
  expect(outcome, JSON.stringify(outcome)).toMatchObject({ state: "done", folder });
  return {
    manifest: JSON.parse(await readFile(path.join(folder, "manifest.json"), "utf8")) as ShotManifest,
    rows: JSON.parse(await readFile(path.join(folder, "data.json"), "utf8")) as WebDataRow[],
  };
};

describe("actionTypeOf", () => {
  const verbs: WebProvider["verbs"] = {
    "request-review": { title: "Request a review", about: "Asks someone to review", fields: [{ name: "email", type: { kind: "text" }, required: true }, { name: "text", type: { kind: "number" } }], run: async () => undefined },
    "select-part": { title: "Select", who: "part", run: async () => undefined },
  };

  it("is the house's alone without a provider's verbs", () => {
    expect(actionTypeOf()).toEqual(ACTION_TYPE);
    expect(actionTypeOf({})).toEqual(ACTION_TYPE);
    expect(ACTION_TYPE.fields.map((f) => f.name)).toEqual(["t", "who", "do", "hold", "text", "key", "path", "dy"]);
  });

  it("offers the provider's verbs beside the house's, its fields joining the payload and who naming its kinds", () => {
    const type = actionTypeOf({ verbs });
    const does = type.fields.find((f) => f.name === "do")!.type;
    expect(does.kind === "choice" && does.options.map((o) => o.id)).toEqual(["click", "double-click", "right-click", "drag", "type", "press", "scroll", "moment", "request-review", "select-part"]);
    expect(does.kind === "choice" && does.options.at(-1)).toEqual({ id: "select-part", title: "Select" });
    // A field the house names keeps the house's; its own is said to be its verb's, and no action has to give it.
    expect(type.fields.map((f) => f.name)).toEqual(["t", "who", "do", "hold", "text", "key", "path", "dy", "email"]);
    expect(type.fields.at(-1)).toEqual({ name: "email", type: { kind: "text" }, about: "request-review: email (needed)." });
    expect(type.fields.find((f) => f.name === "who")!.about).toMatch(/select-part: a part \(its catalog's\)\.$/);
    expect(type.about).toMatch(/request-review: Asks someone to review\. select-part: Select\.$/);
  });
});

describe("fillRoute", () => {
  it("fills a route's params, drops an optional one left out, and refuses a needed one left out", () => {
    expect(fillRoute("/explorer/product/:productId/:tab?", { productId: "p 1" })).toBe("/explorer/product/p%201");
    expect(fillRoute("/explorer/product/:productId/:tab?", { productId: "p1", tab: "versions" })).toBe("/explorer/product/p1/versions");
    expect(() => fillRoute("/workshop/:instructionId", {})).toThrow(/needs :instructionId/);
  });

  it("fills a needed param from the params, else the fixture, and an optional one from the params only", () => {
    const fixture = { productId: "p1", tab: "downloads", folderId: "f9" };
    expect(fillRoute("/explorer/product/:productId/:tab?", {}, fixture)).toBe("/explorer/product/p1");
    expect(fillRoute("/explorer/product/:productId/:tab?", { tab: "versions" }, fixture)).toBe("/explorer/product/p1/versions");
    expect(fillRoute("/explorer/product/:productId/:tab?", { productId: "p2" }, fixture)).toBe("/explorer/product/p2");
    expect(fillRoute("/explorer/:folderId?", {}, fixture)).toBe("/explorer");
    expect(() => fillRoute("/workshop/:instructionId", {}, fixture)).toThrow(/needs :instructionId/);
  });
});

/** A recipe with nothing of its own, for what a provider adds to it. */
const bare = (more: Partial<AnyRecipe> = {}): AnyRecipe => ({ about: "Nothing.", film: async () => undefined, ...more }) as AnyRecipe;
const places = [
  { id: "explorer", title: "Explorer", route: "/explorer/:folderId?" },
  { id: "workshop", title: "Workshop", route: "/workshop/:instructionId", params: [{ name: "preassembly", type: { kind: "text" as const } }] },
  { id: "viewer", title: "Smart Viewer", app: "viewer", route: "/assembler/:instructionId" },
];

describe("a provider's value types", () => {
  const cameraView = { name: "cameraView", title: "View", fields: [{ name: "position", type: { kind: "values" as const, name: "number" } }] };
  const provider: WebProvider = {
    valueTypes: [cameraView],
    verbs: { view: { title: "Set the view", fields: [{ name: "pose", type: { kind: "value", name: "cameraView" } }], run: async () => undefined } },
  };

  it("join every recipe's beside its own, a recipe's of the same name winning, and the route recipe's", () => {
    const names = (r: AnyRecipe) => (r.valueTypes ?? []).map((t) => t.name);
    expect(names(withProvider(bare(), provider))).toEqual(["cameraView"]);
    const own = { name: "cameraView", title: "Its own", fields: [] };
    expect(withProvider(bare({ valueTypes: [own] }), provider).valueTypes).toEqual([own]);
    expect(names(routeRecipe(provider))).toEqual(["webAction", "point", "cameraView"]);
    expect(names(withProvider(routeRecipe(provider), provider))).toEqual(["webAction", "point", "cameraView"]);
    expect(names(withProvider(bare(), {}))).toEqual([]);
  });

  it("let the route recipe check an action whose field names one, as the fixture's pick-step's pose does", async () => {
    const check = (schedule: unknown[]) => provided().check({ recipe: "route", parameters: { start: { place: "steps" }, schedule } });
    expect(await check([{ t: 0, who: "step:3", do: "pick-step", pose: { turn: 90 } }])).toEqual({ ok: true, problems: [] });
    expect((await check([{ t: 0, who: "step:3", do: "pick-step", pose: { turn: "half" } }])).problems[0]?.message).toMatch(/turn/);
    const d = await provided().describe();
    expect(d.valueTypes.map((t) => t.name)).toContain("stepPose");
  }, 30_000);
});

describe("a provider's verbs in its catalog", () => {
  it("are tagged by the kind they say, else command when they have settled and helper when they don't", async () => {
    const run = async () => undefined;
    const { entries } = await catalogOf(
      {
        verbs: {
          plain: { title: "Plain", run },
          waits: { title: "Waits", run, settled: () => true },
          said: { title: "Said", kind: "command", run },
          "waits-itself": { title: "A helper that waits", kind: "helper", run, settled: () => true },
        },
      },
      "http://localhost",
    );
    expect(entries.map((e) => [e.id, e.tags])).toEqual([["plain", ["helper"]], ["waits", ["command"]], ["said", ["command"]], ["waits-itself", ["helper"]]]);
  });
});

describe("a provider's start", () => {
  it("is its declared start when it names one of its places, else its first place", () => {
    expect(defaultStart({ places })).toEqual({ place: "explorer" });
    expect(defaultStart({ places, start: { place: "workshop" } })).toEqual({ place: "workshop" });
    expect(defaultStart({ places, start: { place: "workshop", params: { preassembly: "Motor" } } })).toEqual({ place: "workshop", params: { preassembly: "Motor" } });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(defaultStart({ places, start: { place: "nowhere" } })).toEqual({ place: "explorer" });
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/names no place of its own \("nowhere"\)/));
    warn.mockRestore();
    expect(defaultStart({})).toBeUndefined();
  });

  it("is every recipe's start default, the route recipe's too", () => {
    const provider: WebProvider = { places, start: { place: "workshop" } };
    const startOf = (r: AnyRecipe) => r.parameters?.find((p) => p.name === "start")?.default;
    expect(startOf(withProvider(bare(), provider))).toEqual({ place: "workshop" });
    expect(startOf(withProvider(routeRecipe(provider), provider))).toEqual({ place: "workshop" });
    expect(startOf(withProvider(bare(), { places }))).toEqual({ place: "explorer" });
  });
});

describe("a provider's apps", () => {
  const fixture = { instructionId: "i1" };
  it("are its origins by name, or a function of the producer's url giving them", () => {
    expect(urlOf({ places, apps: { viewer: "http://localhost:4300/" } }, { place: "viewer" }, fixture, "http://localhost:4200")).toBe("http://localhost:4300/assembler/i1");
    const derived: WebProvider = { places, apps: (url) => ({ viewer: url.replace(":4200", ":4300") }) };
    expect(urlOf(derived, { place: "viewer" }, fixture, "http://10.0.0.2:4200")).toBe("http://10.0.0.2:4300/assembler/i1");
    // A place on no named app opens on the producer's url; an optional param only when the start names it.
    expect(urlOf(derived, { place: "explorer" }, { folderId: "f1" }, "http://10.0.0.2:4200")).toBe("http://10.0.0.2:4200/explorer");
    expect(urlOf(derived, { place: "explorer", params: { folderId: "f1" } }, {}, "http://10.0.0.2:4200")).toBe("http://10.0.0.2:4200/explorer/f1");
  });
});

describe("learning the catalog from a film's page", () => {
  const page = {} as Page;
  const step = (id: string) => ({ kind: "part", id, title: id, text: null, tags: [], facts: {}, picture: null });
  const sampled: WebProvider<{ sample: string }> = {
    fixtures: { parameters: [{ name: "sample", type: { kind: "text" } }], setup: async () => ({ value: { sample: "x" } }) },
    catalog: async ({ page: p, params }) => ({
      kinds: { part: { title: "Part", nameBy: "part:<name>" } },
      entries: p ? [step("sample:x"), step(`part:${String(params?.sample)}-Battery`)] : [step("sample:x")],
    }),
  };
  const fileIn = async () => path.join(await mkdtemp(path.join(tmpdir(), "hs-learned-")), "shots", LEARNED_FILE);
  const quiet = () => vi.spyOn(console, "warn").mockImplementation(() => undefined);

  it("keeps only what the page added, by the fixture's parameters, and offers the last beside what it always offers, marked learned", async () => {
    const file = await fileIn();
    const airscrew = await learnCatalog(sampled, { url: "u", page, params: { sample: "airscrew", schedule: [] }, recipe: "route" }, file);
    expect(airscrew).toMatchObject({ recipe: "route", parameters: { sample: "airscrew" }, entries: [{ id: "part:airscrew-Battery" }] });
    await learnCatalog(sampled, { url: "u", page, params: { sample: "torch" }, recipe: "tour" }, file);
    const last = await lastLearned(file);
    expect(last).toMatchObject({ parameters: { sample: "torch" } });
    // Both samples are kept, each by its own parameters.
    expect(Object.keys((JSON.parse(await readFile(file, "utf8")) as { learned: object }).learned)).toHaveLength(2);
    const { entries, kinds } = await catalogOf(sampled, "u", last);
    expect(kinds.part).toEqual({ title: "Part", nameBy: "part:<name>" });
    expect(entries.map((e) => [e.id, e.tags])).toEqual([["sample:x", []], ["part:torch-Battery", ["learned"]]]);
    expect(entries[1]!.facts.learned).toEqual({ at: last!.at, recipe: "tour", parameters: { sample: "torch" } });
  });

  it("never fails or holds a film: a provider that throws or hangs leaves a warning and what was kept", async () => {
    const file = await fileIn();
    await learnCatalog(sampled, { url: "u", page, params: { sample: "airscrew" }, recipe: "route" }, file);
    const before = await readFile(file, "utf8");
    const warn = quiet();
    const throws: WebProvider = { ...sampled, catalog: async () => Promise.reject(new Error("no hooks")) } as WebProvider;
    expect(await learnCatalog(throws, { url: "u", page, params: { sample: "airscrew" }, recipe: "route" }, file)).toBeNull();
    const hangs: WebProvider = { ...sampled, catalog: () => new Promise(() => undefined) } as WebProvider;
    expect(await learnCatalog(hangs, { url: "u", page, params: { sample: "airscrew" }, recipe: "route" }, file, 50)).toBeNull();
    expect(warn.mock.calls.map((c) => String(c[0]))).toEqual([expect.stringMatching(/no hooks/), expect.stringMatching(/didn't answer in 0.05 s/)]);
    warn.mockRestore();
    // A page that adds nothing (a place showing no parts) keeps the sample's last.
    const nothing: WebProvider = { ...sampled, catalog: async () => ({ entries: [step("sample:x")] }) } as WebProvider;
    expect(await learnCatalog(nothing, { url: "u", page, params: { sample: "airscrew" }, recipe: "route" }, file)).toBeNull();
    expect(await readFile(file, "utf8")).toBe(before);
    // A file that doesn't read is no catalog's.
    await writeFile(file, "{");
    expect(await lastLearned(file)).toBeNull();
    expect(await lastLearned(path.join(path.dirname(file), "none.json"))).toBeNull();
  });
});

describe("a producer with a provider", () => {
  it("describes its recipes with a start and the fixture's parameters, their schedules taking its verbs, and the built-in route beside page", async () => {
    const d = await provided().describe();
    expect(whyInvalid("DescribeResponse", d)).toBeNull();
    expect(d.recipes.map((r) => r.name)).toEqual(["picked", "viewed", "page", "route"]);
    const picked = d.recipes[0]!;
    expect(picked.parameters.map((p) => p.name)).toEqual(["schedule", "start", "user"]);
    expect(picked.parameters[1]).toMatchObject({ type: { kind: "value", name: "start" }, default: { place: "steps" } });
    const route = d.recipes[3]!;
    expect(route.parameters.map((p) => p.name)).toEqual(["schedule", "start", "user"]);
    expect(route.events?.find((e) => e.kind === "action")?.key).toBe("action_key");
    // The page recipe keeps its own: it opens a path, not a place.
    expect(d.recipes[2]!.parameters.map((p) => p.name)).toEqual(["path", "seconds", "schedule", "size"]);
    const action = d.valueTypes.find((t) => t.name === "webAction")!;
    const does = action.fields.find((f) => f.name === "do")!.type;
    expect(does.kind === "choice" && does.options.slice(-2)).toEqual([{ id: "draw-on-pad", title: "Draw on the pad" }, { id: "pick-step", title: "Pick" }]);
    expect(action.fields.map((f) => f.name)).toContain("name");
    const start = d.valueTypes.find((t) => t.name === "start")!;
    expect(start.fields[0]!.type).toEqual({ kind: "choice", options: [{ id: "steps", title: "Steps" }, { id: "form", title: "The form" }] });
    expect(d.valueTypes.find((t) => t.name === "startParams")!.fields.map((f) => f.name)).toEqual(["tab"]);
  }, 30_000);

  it("answers its catalog from the recipes' own process: its places, its verbs, and its own entries", async () => {
    const c = await provided().catalog();
    expect(whyInvalid("CatalogResponse", c)).toBeNull();
    expect(Object.keys(c.kinds)).toEqual(["place", "verb", "step"]);
    expect(c.entries.filter((e) => e.kind === "place").map((e) => [e.id, e.facts.route])).toEqual([["steps", "/steps.html"], ["form", "/:formId.html"]]);
    expect(c.entries.filter((e) => e.kind === "verb").map((e) => [e.id, e.tags, e.facts.who ?? null])).toEqual([["save-name", ["helper"], null], ["draw-on-pad", ["helper"], null], ["pick-step", ["command"], "step"]]);
    expect(c.entries.filter((e) => e.kind === "step").map((e) => e.title)).toEqual(["Kick", "Snare", "Hi-hat", "Clap"]);
    expect(c.hash).not.toBe("empty");
    expect(await provided().catalog()).toEqual(c);
  }, 30_000);

  it("checks a start and a schedule of its verbs without a browser", async () => {
    const check = (parameters: Record<string, unknown>, recipe = "route") => provided().check({ recipe, parameters });
    expect(await check({ start: { place: "form" }, schedule: [{ t: 0, who: "page", do: "save-name", name: "Ada" }] })).toEqual({ ok: true, problems: [] });
    expect((await check({ start: { place: "nowhere" } })).problems[0]).toMatchObject({ parameter: "start", message: expect.stringMatching(/place must be one of steps, form/) });
    expect((await check({ schedule: [{ t: 0, who: "page", do: "dance" }] })).problems[0]?.message).toMatch(/do must be one of click, .*save-name, draw-on-pad, pick-step/);
    expect(await check({}, "picked")).toEqual({ ok: true, problems: [] });
  }, 30_000);

  it("forwards a recording's start and the fixture's parameters to its recorder, refusing a start at no place of its own", async () => {
    const recorder = provided().recorder()!;
    expect(await recorder.record({ name: "from-the-form", start: { place: "nowhere" } })).toEqual({ state: "failed", message: 'There\'s no place "nowhere"; the places are steps, form.' });
    const asked = await recorder.record({ name: "from-the-form", start: { place: "form", params: { tab: "a" } }, parameters: { user: "Grace" } });
    expect(asked.state === "failed" && JSON.parse(asked.message)).toEqual({ start: { place: "form", params: { tab: "a" } }, parameters: { user: "Grace" } });
  }, 30_000);

  it("films the route recipe from a place: a helper verb as an ordinary action, the fixture filling the route, the provider's state on every row", async () => {
    const { manifest, rows } = await film("route", { start: { place: "form" }, schedule: [{ t: 0.1, who: "page", do: "save-name", name: "Grace" }] });
    // The action lands on the frame the verb began, in the words of its title: what marks pin to, what Verify reaches.
    // Each click it makes is a region, named by the control's words; the first is the action's.
    expect(manifest.actions).toEqual([{ frame: 3, do: "save-name", who: "page", words: 'Save the name: "Grace"', region: "Save" }]);
    const measured = (name: string) => rows.map((r, i) => [i, r.regions?.[name]] as const).filter(([, box]) => box);
    expect(rows[3]!.regions).toBeUndefined();
    // Save is measured from the frame the pointer starts for it (after the fill, 18 + 3 + 10 frames in), Agree from its own (30 frames on), and both where the page has them.
    expect(measured("Save")[0]).toEqual([34, [expect.any(Number), expect.any(Number), expect.any(Number), expect.any(Number)]]);
    expect(measured("Agree")[0]![0]).toBe(34 + 30);
    expect(Object.keys(rows.at(-1)!.regions!).sort()).toEqual(["Agree", "Save"]);
    expect(rows[3]).toMatchObject({ action: 'Save the name: "Grace"', action_key: "save-name:page" });
    expect(rows.every((r) => r.path === "/form.html")).toBe(true);
    // From frame 3: fill 18 + 3 + 10 ("Grace" at 2 frames a key), click 30, check 30, waitForTimeout 15; then the house's tail of 30.
    expect(rows.length).toBe(3 + 31 + 30 + 30 + 15 + 30);
    expect(manifest.clip).toEqual({ name: "route" });
  }, 60_000);

  it("films a command verb: the pointer to its subject, a press shown, the subject's region measured, and its settled waited for in page time", async () => {
    const { manifest, rows } = await film("route", { start: { place: "steps" }, schedule: [{ t: 0, who: "step:3", do: "pick-step" }] });
    // Its words name its subject as the page does, after its title; its region is its subject's.
    expect(manifest.actions).toEqual([{ frame: 18, do: "pick-step", who: "step:3", words: "Pick Hi-hat", region: "step-3" }]);
    expect(rows[18]!.pointer.down).toBe(true);
    expect(rows[0]!.regions).toEqual({ "step-3": [1350, 300, 450, 60] });
    expect(rows[18]!.pointer).toMatchObject({ x: 1575, y: 330 });
    // The press on frames 18 to 20, then its settled waited for: the command's 200 ms, 6 frames to frame 26, then the house's tail of 30.
    expect(rows.length).toBe(21 + 6 + 30);
  }, 60_000);

  it("names the action a film failed at in its stage or its clip, with the provider's residue for it (#222)", async () => {
    const dry = async (parameters: Record<string, unknown>) =>
      provided().film({ recipe: "picked", parameters, folder: path.join(await mkdtemp(path.join(tmpdir(), "hs-failed-")), "v"), dry: true });
    const staged = await dry({ user: "Lost" });
    expect(staged).toMatchObject({ state: "failed", code: "stage_failed", message: expect.stringMatching(/stage failed: .*"nowhere"/), failedAt: { section: "stage", index: 1, do: "click", who: "nowhere", residue: "locator" } });
    expect(whyInvalid("FilmOutcome", staged)).toBeNull();
    const played = await dry({ schedule: [{ t: 0, who: "step:1", do: "pick-step" }, { t: 1, who: "nowhere", do: "click" }] });
    expect(played).toMatchObject({ state: "failed", failedAt: { section: "clip", clip: "picked", index: 1, do: "click", who: "nowhere", residue: "locator" } });
    // The first verb of the schedule landed before the second failed.
    expect(played.state === "failed" && played.reached?.[0]?.actions.map((a) => a.do)).toEqual(["pick-step"]);
  }, 60_000);

  it("plays a recipe's schedule through the provider, its stage opening the start and doing a verb unfilmed on the real page", async () => {
    const { manifest, rows } = await film("picked", {});
    expect(rows[0]).toMatchObject({ active: 2, status: "", path: "/steps.html" });
    expect((manifest.actions as { frame: number; do: string; words: string }[]).map((a) => [a.frame, a.do, a.words])).toEqual([
      // At 0.2 s (frame 6), then the house's 18-frame move to its subject.
      [24, "pick-step", "Pick Hi-hat"],
      [63, "click", "Click Play"],
    ]);
    const settled = rows.findIndex((r) => r.active === 3);
    // The press shows on frames 24 to 26; the command's 200 ms are 6 frames of page time after it.
    expect(settled).toBe(26 + 6);
    expect(rows.at(-1)).toMatchObject({ active: 3, status: "playing step 3" });
  }, 60_000);

  it("films a recorded command as its verb: the hook's pick-step where the row's click was, the pointer's way to the row its move to the subject", async () => {
    const mods = { ctrl: false, meta: false, alt: false, shift: false };
    const row = { kind: "step", args: { n: 3 }, box: [1350, 300, 450, 60] as [number, number, number, number], at: [0.5, 0.5] as [number, number] };
    const play = { kind: "play", args: {}, box: [0, 0, 10, 10] as [number, number, number, number], at: [0.5, 0.5] as [number, number] };
    const performance: Performance = {
      version: 1,
      video: "picked-by-hand",
      events: [
        { type: "down", t: 1000, x: 1575, y: 330, button: "left", mods, target: row },
        { type: "up", t: 1010, x: 1575, y: 330 },
        { type: "command", t: 1050, name: "pick", args: { step: 3 } },
        { type: "down", t: 2500, x: 5, y: 5, button: "left", mods, target: play },
        { type: "up", t: 2510, x: 5, y: 5 },
      ],
    };
    const converted = fromPerformance(performance, { event: (e) => (e.type === "command" ? { do: "pick-step", who: `step:${String((e.args as { step: number }).step)}` } : undefined) });
    const schedule = converted.clips[0]!.schedule;
    expect(schedule).toEqual([
      // The clip begins at the press, with no marker: at once.
      { t: 0, who: "step:3", do: "pick-step", hold: 1 },
      // 2500 − 1010 − 600 ms after the row's release: 27 frames held.
      { t: 1.9, who: "play", do: "click", hold: 1 },
    ]);
    const { manifest, rows } = await film("route", { start: { place: "steps" }, schedule });
    // The house's 18-frame move to its subject, the row; Play at frame 57 and its move.
    expect((manifest.actions as { frame: number; do: string; words: string }[]).map((a) => [a.frame, a.do, a.words])).toEqual([
      [18, "pick-step", "Pick Hi-hat"],
      [75, "click", "Click Play"],
    ]);
    expect(rows[18]!.pointer).toMatchObject({ x: 1575, y: 330, down: true });
    expect(rows.at(-1)).toMatchObject({ path: "/steps.html" });
  }, 60_000);

  it("films a canvas drag folded into a helper that takes positions: a tool picked, a drag across the pad and a label typed read as one verb whose arguments are where in the pad it started and how far it went", async () => {
    const mods = { ctrl: false, meta: false, alt: false, shift: false };
    const target = (kind: string, box: [number, number, number, number]) => ({ kind, args: {}, box, at: [0.5, 0.5] as [number, number] });
    const performance: Performance = {
      version: 3,
      video: "pad",
      events: [
        { type: "down", t: 1000, x: 10, y: 10, button: "left", mods, target: target("tool", [0, 0, 20, 20]) },
        { type: "up", t: 1050, x: 10, y: 10 },
        // The pad is the box [700, 300, 400, 200] of the page; the drag's points are the page's CSS px.
        { type: "down", t: 2000, x: 750, y: 350, button: "left", mods, target: target("pad", [700, 300, 400, 200]) },
        { type: "move", t: 2200, x: 900, y: 400 },
        { type: "up", t: 2400, x: 1050, y: 450 },
        { type: "key", t: 3000, key: "M", mods, editable: true },
        { type: "key", t: 3050, key: "o", mods, editable: true },
      ],
    };
    const fold: FoldHook = (gestures) => {
      const drag = gestures.findIndex((g) => g.gesture.do === "drag");
      const down = gestures[drag]?.event as { target: { box: number[] } } | undefined;
      const path = gestures[drag]?.gesture.path;
      if (!down || !path) return [];
      const [bx, by] = down.target.box as [number, number];
      const [from, to] = [path[0]!, path.at(-1)!];
      // A click on a tool, then the drag across the pad, then the label typed: the helper's arguments are the pad's own positions.
      return [{ from: drag - 1, to: drag + 1, gesture: { do: "draw-on-pad", who: "page", startX: from.x - bx, startY: from.y - by, deltaX: to.x - from.x, deltaY: to.y - from.y } }];
    };
    const [clip] = fromPerformance(performance, { fold }).clips;
    expect(clip!.schedule).toEqual([{ t: 0, do: "draw-on-pad", who: "page", startX: 50, startY: 50, deltaX: 300, deltaY: 100, hold: expect.any(Number) }]);
    // The schedule is valid for the provider's action type, and it films: the drag lands where it was drawn.
    expect(await provided().check({ recipe: "route", parameters: { start: { place: "form" }, schedule: clip!.schedule } })).toEqual({ ok: true, problems: [] });
    const { manifest, rows } = await film("route", { start: { place: "form" }, schedule: clip!.schedule });
    expect(manifest.actions).toEqual([{ frame: 0, do: "draw-on-pad", who: "page", words: "Draw on the pad" }]);
    expect(rows.at(-1)).toMatchObject({ path: "/form.html" });
  }, 60_000);

  const draw = { who: "page", do: "draw-on-pad", startX: 50, startY: 50, deltaX: 100, deltaY: 20 };

  it("marks a beat by itself at a command's landing, a helper's end and a camera action's end, named by their words and numbered when repeated, a pointer verb marking none", async () => {
    const { manifest, rows } = await film("viewed", {
      schedule: [
        // A command: the pointer's 18 frames, the press to 21, its 6 frames to settle: landed at frame 27.
        { t: 0, who: "step:3", do: "pick-step" },
        // A pointer verb: marks none.
        { t: 2, who: "play", do: "click" },
        // A helper, twice: each beat where it returned, the second's words numbered.
        { t: 4, ...draw },
        { t: 8, ...draw },
      ],
      camera: [{ t: 6, do: "view", who: "step:3", move: 12 }],
    });
    // The manifest lists them, and each lands in the row of its frame.
    expect(manifest.beats).toEqual([
      { name: "Pick Hi-hat", frame: 27 },
      { name: "Draw on the pad", frame: 149 },
      { name: "Look at step:3", frame: 192 },
      { name: "Draw on the pad-2", frame: 269 },
    ]);
    expect((manifest.actions as { frame: number; do: string }[]).map((a) => [a.frame, a.do])).toEqual([[18, "pick-step"], [78, "click"], [120, "draw-on-pad"], [240, "draw-on-pad"]]);
    expect(rows.flatMap((r) => (r.beat ? [[r.frame, r.beat]] : []))).toEqual((manifest.beats as { name: string; frame: number }[]).map((b) => [b.frame, b.name]));
    // The camera action's end: its move began at frame 180 and took 12.
    expect(manifest.camera).toEqual([{ frame: 180, do: "view", who: "step:3", words: "Look at step:3" }]);
  }, 90_000);

  it("leaves a beat to a person's moment within 0.2 s of the one the film would mark, and marks both when the moment is further off", async () => {
    const { manifest } = await film("viewed", {
      schedule: [
        // The command lands at frame 27; the moment at frame 30 takes its beat.
        { t: 0, who: "step:3", do: "pick-step" },
        { t: 1, who: "picked", do: "moment" },
        // The helper returns at frame 149 and the moment at 149 + 1 s: a beat each.
        { t: 4, ...draw },
        { t: 6, who: "later", do: "moment" },
        { t: 8.5, who: "settled", do: "moment" },
      ],
      // A camera action ending at frame 252, the moment at 255 winning its beat.
      camera: [{ t: 8, do: "view", who: "step:3", move: 12 }],
    });
    expect(manifest.beats).toEqual([
      { name: "picked", frame: 30 },
      { name: "Draw on the pad", frame: 149 },
      { name: "later", frame: 180 },
      { name: "settled", frame: 255 },
    ]);
  }, 90_000);

  it("learns its catalog from each film's and Verify's page once staged, keeps it in the shots folder, and offers the last beside its own, a failing provider catalog failing nothing", async () => {
    const shots = path.join(await mkdtemp(path.join(tmpdir(), "hs-learning-")), "shots");
    const producer = provided(shots);
    const learnedFile = path.join(shots, LEARNED_FILE);
    const screens = async () => (await producer.catalog()).entries.filter((e) => e.kind === "screen").map((e) => [e.id, e.title, e.tags, e.facts.user, (e.facts.learned as { parameters: unknown }).parameters]);
    expect(await screens()).toEqual([]);

    const filmed = await producer.film({ recipe: "route", parameters: { start: { place: "steps" } }, folder: path.join(shots, "route-1") });
    expect(filmed.state).toBe("done");
    expect(await screens()).toEqual([["screen:/steps.html", "Steps", ["learned"], "Ada", { user: "Ada" }]]);
    const c = await producer.catalog();
    expect(whyInvalid("CatalogResponse", c)).toBeNull();
    expect(Object.keys(c.kinds)).toEqual(["place", "verb", "step", "screen"]);
    // Its steps stay what it always offers, not learned again.
    expect(c.entries.filter((e) => e.kind === "step").every((e) => e.tags.length === 0)).toBe(true);

    // A Verify learns too, for its own fixture.
    const verified = await producer.film({ recipe: "route", parameters: { start: { place: "form" }, user: "Grace" }, folder: path.join(await mkdtemp(path.join(tmpdir(), "hs-verify-")), "v"), dry: true });
    expect(verified.state).toBe("verified");
    expect(await screens()).toEqual([["screen:/form.html", "Form", ["learned"], "Grace", { user: "Grace" }]]);

    // A provider catalog that throws on the page is left out, and the film lands.
    const before = await readFile(learnedFile, "utf8");
    const broken = await producer.film({ recipe: "route", parameters: { start: { place: "steps" }, user: "Broken" }, folder: path.join(shots, "route-2") });
    expect(broken.state).toBe("done");
    expect(await readFile(learnedFile, "utf8")).toBe(before);
    // Without a shots folder nothing is learned.
    expect(existsSync(path.join(root, LEARNED_FILE))).toBe(false);
  }, 90_000);
});
