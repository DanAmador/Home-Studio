import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { cp, mkdtemp, readFile, readdir } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { FilmProgress, RecordProgress, ShotManifest } from "@homestudio/contract";
import type { WebDataRow } from "@homestudio/contract/browser";
import { whyInvalid } from "@homestudio/engine";
import { BrowserProducer, browserAdapter } from "../src";

const here = path.dirname(fileURLToPath(import.meta.url));
const site = path.join(here, "fixtures/site");
const root = path.join(here, "fixtures/producer");

let server: Server;
let url: string;

beforeAll(async () => {
  server = createServer((req, res) => {
    const file = path.join(site, req.url === "/" ? "index.html" : (req.url ?? "").split("?")[0]!);
    if (!file.startsWith(site) || !existsSync(file)) return void res.writeHead(404).end();
    res.writeHead(200, { "content-type": "text/html" }).end(readFileSync(file));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

/** The fixture producer: check and describe answer from its recipes' own process, which opens no browser for them. */
const noBrowser = () => new BrowserProducer("fixture", root, { url });

/** One frame's pixels in a box of the clip, as RGB triples. */
const pixels = (file: string, frame: number, [x, y, w, h]: [number, number, number, number]) => {
  const raw = execFileSync("ffmpeg", ["-v", "error", "-i", file, "-vf", `select=eq(n\\,${frame}),crop=${w}:${h}:${x}:${y}`, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]);
  return Array.from({ length: raw.length / 3 }, (_, i) => [raw[i * 3]!, raw[i * 3 + 1]!, raw[i * 3 + 2]!]);
};

const frameCount = (file: string) =>
  Number(execFileSync("ffprobe", ["-v", "error", "-count_frames", "-select_streams", "v:0", "-show_entries", "stream=nb_read_frames", "-of", "csv=p=0", file]).toString().trim());

describe("describe", () => {
  it("lists one recipe per module, named by its file, with its value types and the camera's events, leaving out one that won't load", async () => {
    const d = await noBrowser().describe();
    expect(whyInvalid("DescribeResponse", d)).toBeNull();
    expect(d.producer).toBe("fixture");
    expect(d.recipes.map((r) => r.name)).toEqual(["tour", "page"]);
    const tour = d.recipes[0]!;
    expect(tour.needs).toEqual({ ui: false, stage: null });
    expect(tour.parameters.map((p) => p.name)).toEqual(["frames", "label", "schedule"]);
    expect(tour.rules).toEqual(["label isn't stop."]);
    expect(tour.events?.map((e) => [e.kind, e.columns, e.when])).toEqual([["beat", "beat", "says"], ["note", "note", "says"], ["action", "action", "says"], ["camera", "camera", "says"]]);
    expect(d.valueTypes.map((t) => t.name)).toEqual(["tourAction", "pageAction"]);
  });

  it("has an empty catalog", async () => {
    const c = await noBrowser().catalog();
    expect(whyInvalid("CatalogResponse", c)).toBeNull();
    expect(c.entries).toEqual([]);
  });
});

describe("check, without a browser", () => {
  const check = (parameters: Record<string, unknown>, recipe = "tour") => noBrowser().check({ recipe, parameters });

  it("passes the defaults and a schedule of the recipe's own value type", async () => {
    expect(await check({})).toEqual({ ok: true, problems: [] });
    expect(await check({ schedule: [{ t: 0.5, do: "click", who: "#btn", hold: 1 }] })).toEqual({ ok: true, problems: [] });
  });

  it("refuses bad values per parameter", async () => {
    const answer = await check({ frames: "six", colour: "red", schedule: [{ t: -1, do: "click" }] });
    expect(whyInvalid("CheckResponse", answer)).toBeNull();
    expect(answer.ok).toBe(false);
    expect(answer.problems.map((p) => [p.code, p.parameter])).toEqual([
      ["invalid_parameter", "colour"],
      ["invalid_parameter", "frames"],
      ["invalid_parameter", "schedule"],
    ]);
    expect((await check({ frames: 500 })).problems[0]?.message).toMatch(/at most 120/);
    expect((await check({ schedule: [{ t: 1, do: "dance" }] })).problems[0]?.message).toMatch(/do must be one of hold, click/);
    expect((await check({ schedule: [{ do: "hold" }] })).problems[0]?.message).toMatch(/needs t/);
  });

  it("runs the recipe's own check once the parameters pass", async () => {
    expect((await check({ label: "stop" })).problems).toEqual([{ code: "invalid_parameter", parameter: "label", message: "label can't be stop." }]);
  });

  it("names an unknown recipe, and says why a broken one can't film", async () => {
    expect((await check({}, "nope")).problems[0]?.code).toBe("unknown_recipe");
    expect((await check({}, "broken")).problems[0]).toMatchObject({ code: "stage_failed", message: expect.stringMatching(/broken on purpose/) });
  });
});

describe("a producer rooted in CommonJS, as a monorepo may be", () => {
  // No "type" in its package.json, so its recipes load as CommonJS; they reach its own lib through its tsconfig's paths,
  // and that lib re-exports with an extensionless `export *`. Each producer's recipes run in a process of their own.
  const cjs = () => new BrowserProducer("cjs", path.join(here, "fixtures/cjs-producer"), { url, tsconfig: "tsconfig.base.json" });

  it("describes its recipe through its own tsconfig's paths", async () => {
    const d = await cjs().describe();
    expect(d.recipes.map((r) => [r.name, r.about])).toEqual([
      ["limited", "Holds for up to 40 frames, filmed from homestudio."],
      ["page", expect.any(String)],
    ]);
  });

  it("checks it with the lib's own limit", async () => {
    expect(await cjs().check({ recipe: "limited", parameters: { frames: 40 } })).toEqual({ ok: true, problems: [] });
    expect((await cjs().check({ recipe: "limited", parameters: { frames: 41 } })).problems).toEqual([
      { code: "invalid_parameter", parameter: "frames", message: "frames is at most 40." },
    ]);
  });

  it("films it", async () => {
    const folder = path.join(await mkdtemp(path.join(tmpdir(), "hs-browser-")), "shots", "limited-1");
    const outcome = await cjs().film({ recipe: "limited", parameters: { frames: 4 }, folder });
    expect(outcome, JSON.stringify(outcome)).toMatchObject({ state: "done", folder, manifest: { recipe: "limited", frames: 4, beats: [{ name: "held", frame: 0 }] } });
    expect(frameCount(path.join(folder, "clip.mp4"))).toBe(4);
  }, 60_000);
});

describe("the graph.example.com example", () => {
  const example = path.join(here, "../examples/graph-example");
  const producer = new BrowserProducer("graph-example", example, { url: "https://graph.example.com" });

  it("describes graph-scene and its schedule's value type, and checks it without a browser", async () => {
    const d = await producer.describe();
    expect(d.recipes.map((r) => r.name)).toEqual(["graph-scene", "page"]);
    expect(d.valueTypes.map((t) => [t.name, t.fields.map((f) => f.name)])).toEqual([
      ["graphSceneAction", ["t", "who", "do", "hold"]],
      ["pageAction", ["t", "who", "do", "hold"]],
    ]);
    expect(d.recipes[0]!.parameters.find((p) => p.name === "schedule")?.type).toEqual({ kind: "values", name: "graphSceneAction" });
    expect(await producer.check({ recipe: "graph-scene", parameters: {} })).toEqual({ ok: true, problems: [] });
  });

  it("refuses an action at or after the shot's end, or one that starts before the last has ended, on schedule", async () => {
    const late = await producer.check({ recipe: "graph-scene", parameters: { seconds: 3, schedule: [{ t: 3, do: "hold" }] } });
    expect(late.problems).toEqual([expect.objectContaining({ parameter: "schedule", message: expect.stringMatching(/at or after the shot's end/) })]);
    const overlap = await producer.check({ recipe: "graph-scene", parameters: { schedule: [{ t: 1, do: "orbit", hold: 2 }, { t: 2, do: "hold" }] } });
    expect(overlap.problems[0]?.message).toMatch(/starts before the one before it ends/);
    const verb = await producer.check({ recipe: "graph-scene", parameters: { schedule: [{ t: 1, do: "fly" }] } });
    expect(verb.problems[0]).toMatchObject({ parameter: "schedule", message: expect.stringMatching(/do must be one of hold, point/) });
  });
});

describe("the built-in page recipe", () => {
  /** A website with no folder of its own: nothing on disk yet, as one just added by its URL. */
  const bare = () => new BrowserProducer("site", path.join(tmpdir(), "homestudio-no-such-site"), { url });

  it("is every website's, even one with no folder: path, seconds, a schedule of pageAction, and the picture's size as a view", async () => {
    const d = await bare().describe();
    expect(whyInvalid("DescribeResponse", d)).toBeNull();
    expect(d.recipes.map((r) => r.name)).toEqual(["page"]);
    const page = d.recipes[0]!;
    expect(page.parameters.map((p) => p.name)).toEqual(["path", "seconds", "schedule", "size"]);
    expect(page.parameters.find((p) => p.name === "schedule")?.type).toEqual({ kind: "values", name: "pageAction" });
    expect(page.parameters.find((p) => p.name === "size")).toMatchObject({ type: { kind: "size" }, role: "view", default: "1920x1080" });
    const action = d.valueTypes.find((t) => t.name === "pageAction")!;
    expect(action.fields.map((f) => [f.name, f.type.kind, f.required ?? false])).toEqual([
      ["t", "number", true],
      ["who", "text", false],
      ["do", "choice", true],
      ["hold", "number", false],
    ]);
    expect(action.fields[0]).toMatchObject({ role: "moment" });
    const verbs = action.fields[2]!.type.kind === "choice" ? action.fields[2]!.type.options.map((o) => o.id) : [];
    expect(verbs).toEqual(expect.arrayContaining(["hold", "point", "click", "scroll"]));
  });

  it("checks its defaults, and refuses a path that isn't one, an action at or after the end, and one that overlaps the last", async () => {
    const check = (parameters: Record<string, unknown>) => bare().check({ recipe: "page", parameters });
    expect(await check({})).toEqual({ ok: true, problems: [] });
    expect((await check({ path: "about" })).problems).toEqual([expect.objectContaining({ parameter: "path" })]);
    const late = await check({ seconds: 3, schedule: [{ t: 3, do: "hold" }] });
    expect(late.problems).toEqual([expect.objectContaining({ parameter: "schedule", message: expect.stringMatching(/at or after the shot's end/) })]);
    const overlap = await check({ schedule: [{ t: 1, do: "scroll", hold: 2 }, { t: 2, do: "hold" }] });
    expect(overlap.problems[0]?.message).toMatch(/starts before the one before it ends/);
    expect((await check({ size: "1919x1080" })).problems[0]?.parameter).toBe("size");
  });

  it("gives way to a recipe of the producer's own called page", async () => {
    const own = new BrowserProducer("fixture", root, { url, recipes: "own/*.recipe.ts" });
    const d = await own.describe();
    expect(d.recipes.map((r) => [r.name, r.about])).toEqual([["page", "This producer's own page."]]);
    expect(d.valueTypes).toEqual([]);
  });

  it("films a path at the size asked for, scrolling on schedule, with its progress counting toward the shot's frames", async () => {
    const folder = path.join(await mkdtemp(path.join(tmpdir(), "hs-browser-")), "shots", "page-1");
    const progress: FilmProgress[] = [];
    const parameters = { path: "/long.html", seconds: 1, schedule: [{ t: 0.2, do: "scroll", hold: 0.4 }], size: "960x540" };
    const outcome = await new BrowserProducer("site", root, { url, recipes: "none/*.recipe.ts" }).film({ recipe: "page", parameters, folder }, (p) => progress.push(p));
    expect(outcome, JSON.stringify(outcome)).toMatchObject({ state: "done", folder });
    const manifest = JSON.parse(await readFile(path.join(folder, "manifest.json"), "utf8")) as ShotManifest;
    const rows = JSON.parse(await readFile(path.join(folder, "data.json"), "utf8")) as WebDataRow[];
    expect(manifest).toMatchObject({ recipe: "page", width: 960, height: 540, frames: 30, beats: [{ name: "scroll", frame: 6 }] });
    expect(frameCount(path.join(folder, "clip.mp4"))).toBe(30);
    expect(rows[0]!.scrollY).toBe(0);
    expect(rows[29]!.scrollY as number).toBeGreaterThan(200);
    const counted = progress.filter((p) => p.frames).map((p) => p.frames!);
    expect(counted.at(-1)).toEqual({ done: 30, total: 30 });
    expect(counted.every((f) => f.total === 30)).toBe(true);
  }, 60_000);
});

describe("status", () => {
  it("is ready while the app answers, and not_ready when it doesn't", async () => {
    expect(await noBrowser().status()).toEqual({ ready: true, refusal: null, detail: null });
    const down = new BrowserProducer("fixture", root, { url: "http://127.0.0.1:9" }, { statusTimeoutMs: 1000 });
    expect(await down.status()).toMatchObject({ ready: false, refusal: "not_ready" });
    expect(await down.film({ recipe: "tour", parameters: {}, folder: path.join(tmpdir(), "never") })).toMatchObject({ state: "refused", code: "not_ready" });
  });
});

describe("film", () => {
  it("films a frame-locked shot: as many rows as mp4 frames, the manifest saying so, beats as events, values passed through unchanged", async () => {
    const producer = browserAdapter().create({ id: "fixture", name: "fixture", path: root, adapter: "browser", shotsDir: root, module: null, settings: { url } });
    const folder = path.join(await mkdtemp(path.join(tmpdir(), "hs-browser-")), "shots", "tour-1");
    const schedule = [{ t: 0.2, do: "hold", hold: 0.5 }];
    const progress: FilmProgress[] = [];
    const statuses: string[] = [];
    let handle = "";
    const outcome = await producer.film({ recipe: "tour", parameters: { frames: 10, schedule }, folder }, (p) => progress.push(p), {
      onStarted: (h) => {
        handle = h;
        void producer.status().then((s) => statuses.push(s.refusal ?? "ready"));
      },
    });
    expect(outcome, JSON.stringify(outcome)).toMatchObject({ state: "done", folder });
    expect(whyInvalid("FilmOutcome", outcome)).toBeNull();
    expect(handle).not.toBe("");
    expect(statuses).toEqual(["filming"]);
    expect(progress.some((p) => p.phase.startsWith("Filming"))).toBe(true);

    expect((await readdir(folder)).sort()).toEqual(["clip.mp4", "data.json", "manifest.json"]);
    expect(await readdir(path.dirname(folder))).toEqual(["tour-1"]);
    const manifest = JSON.parse(await readFile(path.join(folder, "manifest.json"), "utf8")) as ShotManifest;
    const rows = JSON.parse(await readFile(path.join(folder, "data.json"), "utf8")) as WebDataRow[];
    expect(whyInvalid("ShotManifest", manifest)).toBeNull();
    expect(whyInvalid("DataTrack", rows)).toBeNull();

    // 10 held + 3 moving + 2 after the click + 2 moving + 3 scrolling.
    expect(rows.length).toBe(20);
    expect(manifest).toMatchObject({ recipe: "tour", fps: 30, width: 1920, height: 1080, frames: 20, parameters: { frames: 10, label: "go", schedule } });
    expect(frameCount(path.join(folder, "clip.mp4"))).toBe(20);
    expect(rows.map((r) => r.frame)).toEqual([...Array(20).keys()]);

    // Page time steps 33 or 34 ms a frame, in whole ms; rAF runs once a frame, timers fire on page time, CSS animations follow it.
    const steps = rows.slice(1).map((r, i) => Math.round((r.t - rows[i]!.t) * 1000));
    expect(new Set(steps)).toEqual(new Set([33, 34]));
    expect(rows.slice(1).map((r, i) => (r.rafs as number) - (rows[i]!.rafs as number))).toEqual(Array(19).fill(1));
    expect(rows.slice(1).map((r, i) => Math.round((r.now as number) - (rows[i]!.now as number)))).toEqual(steps);
    const boxMoves = rows.slice(2, 12).map((r, i) => (r.box as number) - (rows[i + 1]!.box as number));
    for (const [i, moved] of boxMoves.entries()) expect(moved).toBeCloseTo(steps[i + 1]! * 0.2, 0);
    const ticked = (rows[19]!.ticks as number) - (rows[0]!.ticks as number);
    expect(Math.abs(ticked - ((rows[19]!.now as number) - (rows[0]!.now as number)) / 100)).toBeLessThanOrEqual(1);

    expect(rows[0]!.beat).toBe("open");
    expect(rows[10]!.note).toBe(JSON.stringify(schedule));
    expect(rows[13]!.beat).toBe("go");
    expect(manifest.beats).toEqual([{ name: "open", frame: 0 }, { name: "go", frame: 13 }]);
    // The pointer is the data track's, in shot px like the regions, for a cursor cue to draw: the picture has none.
    expect(manifest.pointer).toBe("overlay");
    expect(rows[0]!.pointer).toEqual({ x: 960, y: 540, down: false });
    expect(rows[12]!.pointer).toEqual({ x: 1020, y: 495, down: false });
    expect(rows[13]!.pointer.down).toBe(true);
    // Just below the button, where a drawn arrow's body would be on the first frame: the page's own background.
    for (const [r, g, b] of pixels(path.join(folder, "clip.mp4"), 0, [960, 548, 6, 8])) expect(Math.min(r!, g!, b!), "no pointer drawn").toBeGreaterThan(200);
    expect(rows[14]!.button).toBe("pressed");
    expect(rows[0]!.regions).toEqual({ button: [900, 450, 240, 90], missing: null });
    expect(rows[19]!.scrolled).toBe(200);
  }, 60_000);

  it("stops a film it's told to cancel, from the engine's side of the recipes' process, leaving no shot", async () => {
    const producer = new BrowserProducer("site", root, { url, recipes: "none/*.recipe.ts" });
    const folder = path.join(await mkdtemp(path.join(tmpdir(), "hs-browser-")), "shots", "page-cancelled");
    let handle = "";
    let asked: Promise<string> | null = null;
    const outcome = await producer.film(
      { recipe: "page", parameters: { seconds: 10, size: "640x360" }, folder },
      (p) => {
        if (!asked && (p.frames?.done ?? 0) >= 3) asked = producer.cancel(handle);
      },
      { onStarted: (h) => (handle = h) },
    );
    expect(await asked).toBe("The film stops at its next frame.");
    expect(outcome).toMatchObject({ state: "failed", code: "stage_failed", message: expect.stringMatching(/cancel/i) });
    expect(await readdir(path.dirname(folder))).toEqual([]);
    expect(await producer.status()).toEqual({ ready: true, refusal: null, detail: null });
  }, 60_000);

  it("refuses bad parameters before opening a browser, and leaves no folder", async () => {
    const folder = path.join(await mkdtemp(path.join(tmpdir(), "hs-browser-")), "bad");
    const outcome = await noBrowser().film({ recipe: "tour", parameters: { frames: 0 }, folder });
    expect(outcome).toMatchObject({ state: "failed", code: "invalid_parameter", problems: [{ parameter: "frames" }] });
    expect(existsSync(folder)).toBe(false);
  });

  it("fails a recipe whose stage throws, leaving nothing behind", async () => {
    const folder = path.join(await mkdtemp(path.join(tmpdir(), "hs-browser-")), "shots", "fails");
    const outcome = await new BrowserProducer("fixture", root, { url, recipes: "failing/*.recipe.ts" }).film({ recipe: "stuck", parameters: {}, folder });
    expect(outcome).toMatchObject({ state: "failed", code: "stage_failed", message: expect.stringMatching(/stage failed: nothing to see/) });
    expect(await readdir(path.dirname(folder))).toEqual([]);
  }, 30_000);
});

describe("a recipe made from a performance", () => {
  const performed = () => new BrowserProducer("fixture", root, { url, recipes: "performed/*.recipe.ts" });

  it("describes a schedule per clip, its data as a parameter, the action value type with its payloads, and actions as data-track events", async () => {
    const d = await performed().describe();
    expect(whyInvalid("DescribeResponse", d)).toBeNull();
    const steps = d.recipes.find((r) => r.name === "steps")!;
    expect(steps.about).toBe("Picks a step, notes it, and plays it.");
    // Its file, for HomeStudio to tell its outdated shots; the built-in page has none.
    expect(steps.file).toBe(path.join("performed", "steps.recipe.ts"));
    expect(d.recipes.find((r) => r.name === "page")).not.toHaveProperty("file");
    expect(steps.parameters.map((p) => [p.name, p.title, p.type])).toEqual([
      ["pick-and-play", "Pick and play", { kind: "values", name: "webAction" }],
      ["again", "again", { kind: "values", name: "webAction" }],
      ["clip", "Clip", { kind: "choice", options: [{ id: "pick-and-play", title: "Pick and play" }, { id: "again" }] }],
      ["seed", undefined, { kind: "number" }],
    ]);
    expect(steps.events?.map((e) => [e.kind, e.columns, e.when])).toEqual([["beat", "beat", "says"], ["note", "note", "says"], ["action", "action", "says"], ["camera", "camera", "says"]]);
    // An action's event is named in its id by its verb and who, its words shown: a mark keeps to it when the words change.
    expect(steps.events?.find((e) => e.kind === "action")?.key).toBe("action_key");
    const action = d.valueTypes.find((t) => t.name === "webAction")!;
    expect(action.fields.map((f) => f.name)).toEqual(["t", "who", "do", "hold", "text", "key", "path", "dy"]);
    expect(await performed().check({ recipe: "steps", parameters: {} })).toEqual({ ok: true, problems: [] });
  }, 30_000);

  it("films one clip of its take alone, named by `clip`, through the producer's vocabulary: each action an event on its landing frame with its words, each who a region, the moment a beat, the clip's title and about in the manifest", async () => {
    const folder = path.join(await mkdtemp(path.join(tmpdir(), "hs-browser-")), "shots", "steps-1");
    const outcome = await performed().film({ recipe: "steps", parameters: { clip: "pick-and-play" }, folder });
    expect(outcome, JSON.stringify(outcome)).toMatchObject({ state: "done", folder });
    const manifest = JSON.parse(await readFile(path.join(folder, "manifest.json"), "utf8")) as ShotManifest;
    const rows = JSON.parse(await readFile(path.join(folder, "data.json"), "utf8")) as WebDataRow[];
    expect(whyInvalid("DataTrack", rows)).toBeNull();

    // The last action, the moment, is at frame 213; the performer held 0.5 s (15 frames) after it before the clip's stop.
    expect(rows.length).toBe(228);
    expect(frameCount(path.join(folder, "clip.mp4"))).toBe(228);
    expect(manifest).not.toHaveProperty("take");
    expect(manifest.parameters.clip).toBe("pick-and-play");
    expect(manifest).toMatchObject({
      recipe: "steps",
      frames: 228,
      about: "Picks a step, notes it, and plays it.",
      clip: { name: "pick-and-play", title: "Pick and play" },
      beats: [{ name: "playing", frame: 213 }],
    });
    expect(manifest.actions).toEqual([
      // The vocabulary's name for field:note ("the note field") over its aria-label, step 3's text, play's aria-label over its ▶, and the drag's point by its key.
      { frame: 27, do: "click", who: "field:note", words: "Click the note field", region: "field-note" },
      { frame: 50, do: "type", who: "field:note", words: 'Type "hi" into the note field', region: "field-note" },
      { frame: 63, do: "press", who: "field:note", words: "Press Enter", region: "field-note" },
      { frame: 96, do: "click", who: "step:3", words: "Click Hi-hat", region: "step-3" },
      { frame: 138, do: "drag", who: "here:0.703,0.694", words: "Drag here 0.703, 0.694" },
      { frame: 183, do: "click", who: "play", words: "Click Play", region: "play" },
    ]);
    for (const a of manifest.actions as { frame: number; do: string; who: string; words: string }[]) {
      expect(rows[a.frame]!.action).toBe(a.words);
      expect(rows[a.frame]!.action_key).toBe(`${a.do}:${a.who}`);
    }
    expect(rows.filter((r) => r.action).length).toBe(6);
    expect(rows[27]!.pointer).toMatchObject({ x: 270, y: 157.5, down: true });

    // Every who is measured on every frame, in shot px.
    expect(rows[0]!.regions).toEqual({ "field-note": [120, 135, 300, 45], "step-3": [1350, 300, 450, 60], play: [924, 939, 42, 42] });
    // The stage played unfilmed: step 2 was picked before the first frame.
    expect(rows[0]).toMatchObject({ active: 2, typed: "", status: "" });
    expect(rows[49]!.typed).toBe("");
    expect(rows[54]!.typed).toBe("hi");
    expect(rows[96]!.active).toBe(3);
    expect(rows.at(-1)).toMatchObject({ active: 3, typed: "hi", status: "playing step 3", from: "900,500", to: "1100,560" });
  }, 60_000);

  it("films a take in one run: one shot per clip beside the folder it was given, each with its own clip, data track and manifest naming the take, and the setup between them played unfilmed", async () => {
    const shots = path.join(await mkdtemp(path.join(tmpdir(), "hs-browser-")), "shots");
    const outcome = await performed().film({ recipe: "steps", parameters: {}, folder: path.join(shots, "demo") });
    const first = path.join(shots, "demo-pick-and-play");
    const second = path.join(shots, "demo-again");
    expect(outcome, JSON.stringify(outcome)).toMatchObject({ state: "done", folder: first, shots: [{ folder: first }, { folder: second }] });
    expect(whyInvalid("FilmOutcome", outcome)).toBeNull();
    // Nothing lands in the folder it was given, and nothing is left half-written.
    expect((await readdir(shots)).sort()).toEqual(["demo-again", "demo-pick-and-play"]);

    const read = async (folder: string) => ({
      manifest: JSON.parse(await readFile(path.join(folder, "manifest.json"), "utf8")) as ShotManifest,
      rows: JSON.parse(await readFile(path.join(folder, "data.json"), "utf8")) as WebDataRow[],
    });
    const one = await read(first);
    const two = await read(second);
    expect(one.manifest).toMatchObject({ recipe: "steps", take: "demo", clip: { name: "pick-and-play", title: "Pick and play" }, frames: 228, beats: [{ name: "playing", frame: 213 }] });
    expect(one.manifest.parameters.clip).toBe("pick-and-play");
    expect(one.rows.length).toBe(228);
    expect(frameCount(path.join(first, "clip.mp4"))).toBe(228);

    // again: the play button clicked at frame 18 after the house's move, then 12 frames and the 30-frame tail.
    expect(two.manifest).toMatchObject({ recipe: "steps", take: "demo", clip: { name: "again" }, frames: 51, beats: [], about: "Picks a step, notes it, and plays it." });
    expect(two.manifest.parameters.clip).toBe("again");
    expect(two.manifest.actions).toEqual([{ frame: 18, do: "click", who: "play", words: "Click Play", region: "play" }]);
    expect(two.rows.length).toBe(51);
    expect(frameCount(path.join(second, "clip.mp4"))).toBe(51);
    // Its own shot: frame 0 and t 0 again, measuring only its own who.
    expect(two.rows[0]).toMatchObject({ frame: 0, t: 0, regions: { play: [924, 939, 42, 42] } });
    // The setup picked step 1 unfilmed, after the first clip's last frame and before the second's first.
    expect(one.rows.at(-1)).toMatchObject({ active: 3, status: "playing step 3" });
    expect(two.rows[0]).toMatchObject({ active: 1, status: "playing step 3", typed: "hi" });
    expect(two.rows.at(-1)).toMatchObject({ active: 1, status: "playing step 1" });
  }, 90_000);
});

describe("a camera filmed in the picture", () => {
  const framed = () => new BrowserProducer("fixture", root, { url, recipes: "framed/*.recipe.ts" });

  it("is declared: its camera track a view parameter of its cameraAction value type, whose verbs are what it films, and camera actions data-track events", async () => {
    const d = await framed().describe();
    expect(whyInvalid("DescribeResponse", d)).toBeNull();
    const recipe = d.recipes.find((r) => r.name === "framed")!;
    expect(recipe.parameters.find((p) => p.name === "camera")).toMatchObject({ role: "view", type: { kind: "values", name: "cameraAction" } });
    const type = d.valueTypes.find((t) => t.name === "cameraAction")!;
    expect(type.fields.find((f) => f.name === "do")?.type).toEqual({ kind: "choice", options: [{ id: "frame" }, { id: "wide" }, { id: "tilt" }] });
    expect(recipe.events?.find((e) => e.kind === "camera")).toEqual({ kind: "camera", label: "camera", icon: "video", columns: "camera", when: "says", key: "camera_key" });
  }, 30_000);

  it("records each camera action where it begins: its words in that frame's row, and the manifest's camera", async () => {
    const folder = path.join(await mkdtemp(path.join(tmpdir(), "hs-browser-")), "shots", "framed-1");
    const outcome = await framed().film({ recipe: "framed", parameters: {}, folder });
    expect(outcome, JSON.stringify(outcome)).toMatchObject({ state: "done", folder });
    const manifest = JSON.parse(await readFile(path.join(folder, "manifest.json"), "utf8")) as ShotManifest;
    const rows = JSON.parse(await readFile(path.join(folder, "data.json"), "utf8")) as WebDataRow[];
    expect(whyInvalid("ShotManifest", manifest)).toBeNull();
    expect(manifest.camera).toEqual([
      { frame: 6, do: "frame", who: "button", size: "close", words: "frame the button, close" },
      { frame: 18, do: "tilt", words: "tilt" },
      { frame: 30, do: "wide", words: "wide" },
    ]);
    expect(rows[6]).toMatchObject({ camera: "frame the button, close", camera_key: "frame:button" });
    expect(rows[18]).toMatchObject({ camera: "tilt", camera_key: "tilt" });
    expect(rows[30]).toMatchObject({ camera: "wide", camera_key: "wide" });
    expect(rows.filter((r) => r.camera).length).toBe(3);
    // Framed in the picture: the button's box fills 0.85 of the frame on its binding side (its width), then the page is whole again.
    const button = (frame: number) => rows[frame]!.regions!.button!;
    expect(button(17)[2] / manifest.width).toBeCloseTo(0.85, 2);
    expect(button(rows.length - 1)).toEqual(button(0));
  }, 60_000);
});

describe("a performance's view moves, filmed in the picture (HomeStudio#99)", () => {
  const turned = () => new BrowserProducer("fixture", root, { url, recipes: "turned/*.recipe.ts" });

  it("describes the clip's camera track beside its schedule, a view parameter of the producer's cameraAction, and checks a pose against its value type", async () => {
    const d = await turned().describe();
    expect(whyInvalid("DescribeResponse", d)).toBeNull();
    const recipe = d.recipes.find((r) => r.name === "turntable")!;
    expect(recipe.parameters.map((p) => [p.name, p.role])).toEqual([["turn", undefined], ["turn-camera", "view"]]);
    const track = recipe.parameters[1]!.default as { pose: unknown }[];
    expect(await turned().check({ recipe: "turntable", parameters: { "turn-camera": track } })).toEqual({ ok: true, problems: [] });
    const bent = [{ ...track[0], pose: { angle: "fifty", zoom: 1 } }];
    expect(await turned().check({ recipe: "turntable", parameters: { "turn-camera": bent } })).toMatchObject({ ok: false, problems: [{ parameter: "turn-camera" }] });
  }, 30_000);

  it("films each camera action where it begins, through the producer's own move, and never replays the drag or wheel it stands for; a wheel that moved no view scrolls", async () => {
    const folder = path.join(await mkdtemp(path.join(tmpdir(), "hs-browser-")), "shots", "turntable-1");
    const outcome = await turned().film({ recipe: "turntable", parameters: {}, folder });
    expect(outcome, JSON.stringify(outcome)).toMatchObject({ state: "done", folder });
    const manifest = JSON.parse(await readFile(path.join(folder, "manifest.json"), "utf8")) as ShotManifest;
    const rows = JSON.parse(await readFile(path.join(folder, "data.json"), "utf8")) as WebDataRow[];
    expect(whyInvalid("ShotManifest", manifest)).toBeNull();
    // The drag's turn begins at 1 s (frame 30) and takes 15 frames; the wheel's zoom at 2.5 s (frame 75), 12 frames.
    expect(manifest.camera).toEqual([
      { frame: 30, do: "view", words: "turn the view" },
      { frame: 75, do: "view", words: "turn the view" },
    ]);
    expect(rows[30]).toMatchObject({ camera: "turn the view", camera_key: "view" });
    expect(rows[29]).toMatchObject({ angle: 0, zoom: 1 });
    expect(rows[44]).toMatchObject({ angle: 50, zoom: 1 });
    expect(rows[86]).toMatchObject({ angle: 50, zoom: 1.5 });
    // The scroll at 3.3 s (frame 99): the pointer's 18-frame move to the list, then the wheel lands, 18 frames of it.
    expect(manifest.actions).toEqual([{ frame: 117, do: "scroll", who: "list", words: expect.stringMatching(/^Scroll /), region: "list" }]);
    expect(rows.at(-1)).toMatchObject({ angle: 50, zoom: 1.5, scrolled: 300, presses: 0 });
    // The performer held 1 s after the scroll before stopping: 30 frames.
    expect(manifest.frames).toBe(135 + 30);
  }, 60_000);
});

describe("a dry film (verify)", () => {
  const performed = () => new BrowserProducer("fixture", root, { url, recipes: "performed/*.recipe.ts" });

  it("runs a take down the same path and keeps nothing: each shot's frames, actions and beats, as the film would land them", async () => {
    const folder = path.join(await mkdtemp(path.join(tmpdir(), "hs-browser-")), "verify", "demo");
    const outcome = await performed().film({ recipe: "steps", parameters: {}, folder, dry: true });
    expect(outcome, JSON.stringify(outcome)).toMatchObject({ state: "verified" });
    expect(whyInvalid("FilmOutcome", outcome)).toBeNull();
    if (outcome.state !== "verified") return;
    expect(outcome.reached.map((r) => [r.clip?.name, r.frames, r.actions.map((a) => a.frame), r.beats])).toEqual([
      ["pick-and-play", 228, [27, 50, 63, 96, 138, 183], [{ name: "playing", frame: 213 }]],
      ["again", 51, [18], []],
    ]);
    expect(outcome.reached[0]!.actions[3]).toEqual({ frame: 96, do: "click", who: "step:3", words: "Click Hi-hat", region: "step-3" });
    expect(existsSync(path.dirname(folder))).toBe(false);
  }, 90_000);

  it("fails at the action that couldn't be done, saying what was reached before it, with a screenshot and no shot", async () => {
    const d = await performed().describe();
    const schedule = structuredClone(d.recipes.find((r) => r.name === "steps")!.parameters.find((p) => p.name === "pick-and-play")!.default) as { who: string }[];
    schedule[3]!.who = "nope:1";
    const folder = path.join(await mkdtemp(path.join(tmpdir(), "hs-browser-")), "verify", "demo");
    const outcome = await performed().film({ recipe: "steps", parameters: { clip: "pick-and-play", "pick-and-play": schedule }, folder, dry: true });
    expect(outcome, JSON.stringify(outcome)).toMatchObject({ state: "failed", code: "stage_failed", screenshot: path.join(folder, "failure.png") });
    expect(whyInvalid("FilmOutcome", outcome)).toBeNull();
    if (outcome.state !== "failed") return;
    expect(outcome.message).toContain("nope:1");
    expect(outcome.reached?.map((r) => [r.clip?.name, r.actions.map((a) => a.words), r.beats])).toEqual([["pick-and-play", ["Click the note field", 'Type "hi" into the note field', "Press Enter"], []]]);
    expect(await readdir(folder)).toEqual(["failure.png"]);
    expect(readFileSync(path.join(folder, "failure.png")).subarray(1, 4).toString()).toBe("PNG");
  }, 90_000);
});

describe("record (HomeStudio#95)", () => {
  /** A copy of the fixture producer with a recorder, since recording writes into its folder. */
  const recording = async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "hs-record-"));
    await cp(path.join(here, "fixtures/recorder"), dir, { recursive: true });
    return { dir, producer: new BrowserProducer("rec", dir, { url }) };
  };

  it("is offered only by a producer with a recorder beside its recipes, or where its config says", async () => {
    expect(noBrowser().recorder()).toBeNull();
    const { dir, producer } = await recording();
    expect(producer.recorder()).not.toBeNull();
    expect(new BrowserProducer("rec", dir, { url, recorder: "elsewhere/record.ts" }).recorder()).toBeNull();
  });

  it("records through the producer's recorder in its own process: its progress as it goes, then the kept performance and the recipe written from it, which describe then lists", async () => {
    const { dir, producer } = await recording();
    const said: RecordProgress[] = [];
    const outcome = await producer.recorder()!.record({ name: "say-hello", about: "Says hello again.", script: "quick" }, (p) => said.push(p));
    expect(outcome).toEqual({ state: "done", performance: path.join("videos", "say-hello", "say-hello.recording.json"), recipe: "say-hello", clips: 1 });
    expect(said).toEqual([{ type: "recording" }, { type: "clip", clip: "clip-1" }, { type: "moment", name: "hello" }, { type: "stopped", clip: "clip-1", title: "Say hello" }]);
    expect(existsSync(path.join(dir, "videos/say-hello/say-hello.recording.json"))).toBe(true);
    const d = await producer.describe();
    expect(d.recipes.find((r) => r.name === "say-hello")).toMatchObject({ about: "Says hello again.", file: "homestudio/say-hello.recipe.ts" });
  });

  it("is busy while it records, so a film waits, and a cancel ends it with nothing kept", async () => {
    const { producer } = await recording();
    const said: RecordProgress[] = [];
    const cancel = new AbortController();
    const running = producer.recorder()!.record({ name: "held", script: "wait" }, (p) => said.push(p), cancel.signal);
    await vi.waitFor(() => expect(said).toEqual([{ type: "recording" }]), { timeout: 15_000 });
    expect(await producer.status()).toMatchObject({ ready: false, refusal: "filming", detail: "HomeStudio is recording in this app." });
    expect(await producer.recorder()!.record({ name: "another", script: "quick" })).toEqual({ state: "failed", message: "rec is recording already: one recording at a time." });
    cancel.abort();
    expect(await running).toEqual({ state: "cancelled", message: "Cancelled: nothing was kept." });
    expect((await producer.status()).ready).toBe(true);
  }, 30_000);

  it("refuses a name that can't be a recipe's, or that a recipe has, without opening the recorder; and says why a recorder failed", async () => {
    const { producer } = await recording();
    const said: RecordProgress[] = [];
    const record = (name: string, script = "quick") => producer.recorder()!.record({ name, script }, (p) => said.push(p));
    expect(await record("Say Hello")).toEqual({ state: "failed", message: 'A recording\'s name is its recipe\'s: lowercase letters and digits with single dashes, not "Say Hello".' });
    expect(await record("hello")).toEqual({ state: "failed", message: 'rec has a recipe called "hello" already: name the recording something else.' });
    expect(said).toEqual([]);
    expect(await producer.recorder()!.record({ name: "solo", headless: true })).toEqual({ state: "failed", message: "Only a scripted performance can be recorded without a window." });
    expect(await record("broken", "throw")).toEqual({ state: "failed", message: "The recorder failed: the window wouldn't open" });
  });
});

describe("the adapter", () => {
  it("names what films for its producers the browser", () => {
    expect(browserAdapter().worker).toBe("browser");
  });
});
