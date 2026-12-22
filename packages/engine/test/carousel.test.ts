import { execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, readdir, realpath, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { CAROUSEL_MAX_BYTES, CAROUSEL_MAX_SLIDES } from "@homestudio/contract/carousel";
import type { CompositionDetail, ExportsView, JobsView, Recording, WorkflowRun } from "@homestudio/contract/api";
import type { Pose, PoseReader } from "../src/carousel/frames";
import { CarouselError, type Panel, slidesOf, visiblePanels } from "../src/carousel/slides";
import { cropFor, inFrame } from "../src/carousel/frames";
import { frameWindow, panelsOf, personIn, type SlideSnapper } from "../src/carousel/index";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";
import { bytesOf } from "./tracks-fixtures";

/**
 * The carousel format (workflows 254): a throwaway short of a 28 s set with ten caption groups and a laugh after the last
 * becomes slides of three panels and the punchline alone, drawn here by a fake snapshotter (no HyperFrames) from the
 * page the renderer wrote, with a fake pose reader (no Swift). ffmpeg is real: it makes the set and scores and cuts the frames.
 * Needs ffmpeg and ffprobe on PATH.
 */

const REC = "devlog/set.mp4";
const SECONDS = 28;
/** Ten groups of three words, 2.4 s apart from 1 s: "Line one alpha beta gamma." and so on; each is on screen 1.6 s or so. */
const LINES = ["Alpha", "Bravo", "Charlie", "Delta", "Echo", "Foxtrot", "Golf", "Hotel", "India", "Juliet"];
const WORDS = LINES.flatMap((line, g) =>
  ["says", "the", line].map((text, k) => ({ id: `w${g * 3 + k}`, text, start: 1 + g * 2.4 + k * 0.3, end: 1 + g * 2.4 + k * 0.3 + 0.25, confidence: null })),
);

let media: string;
let jpeg: string;
let engine: Engine;
let store: string;
/** Every page the snapshotter was given, the slide count, and what the pose reader was asked. */
let pages: string[];
let posed: number[][];

beforeAll(async () => {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), "homestudio-carousel-media-")));
  media = path.join(dir, "set.mp4");
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `testsrc=size=640x360:rate=30:duration=${SECONDS}`, "-f", "lavfi", "-i", `sine=frequency=330:duration=${SECONDS}`, "-pix_fmt", "yuv420p", "-shortest", media]);
  jpeg = path.join(dir, "slide.jpg");
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=1080x1350", "-frames:v", "1", "-q:v", "2", jpeg]);
});

/** Slides drawn from a stored JPEG, the page they were asked of kept. */
const snap: SlideSnapper = async (folder, count, out) => {
  pages.push(await readFile(path.join(folder, "index.html"), "utf8"));
  for (let n = 1; n <= count; n++) await copyFile(jpeg, path.join(out, `slide-${String(n).padStart(2, "0")}.jpg`));
};

/** A comedian at the middle of the frame whose arm swings with the time: enough for the pick to rank. */
const pose: PoseReader = async (_video, times) => {
  posed.push(times);
  return times.map((t): Pose => ({ t, pose: { neck: [320, 120, 1], nose: [320, 80, 1], leftShoulder: [280, 130, 1], rightShoulder: [360, 130, 1], leftElbow: [260, 180, 1], rightElbow: [380, 180, 1], leftWrist: [250 + 40 * Math.sin(t * 7), 220, 1], rightWrist: [390, 230, 1] }, open: 0.25 + 0.05 * Math.sin(t * 3), quality: 0.2, face: [290, 60, 60, 60] }));
};

beforeEach(async () => {
  pages = [];
  posed = [];
  const made = await makeProducer();
  store = await makeStore();
  const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "ffmpeg" });
  engine = await createEngine({
    config,
    adapters: { fake: { create: () => new FakeProducer({ active: 0, peak: 0, log: [] }, "t") } },
    commitOf: async () => null,
    transcriber: async () => ({ model: "parakeet-tdt-0.6b-v3", words: WORDS }),
    carousel: { snap, pose },
  });
});
afterEach(async () => {
  await engine.close();
});

type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
const call = (method: Method, url: string, payload?: unknown) => engine.app.inject({ method, url, payload: payload as never });
const ok = async <T>(method: Method, url: string, payload?: unknown): Promise<T> => {
  const res = await call(method, url, payload);
  expect(res.statusCode, res.body).toBeLessThan(300);
  return res.json() as T;
};

/** The set dropped in and heard, its people (P1 the whole time) and laughter (one laugh at 23 to 24 s) written beside it, and a short of all of it with a carousel format. */
async function shortWithCarousel(): Promise<CompositionDetail> {
  const dropped = await call("POST", "/api/library/recordings?folder=devlog&name=set.mp4", await readFile(media));
  expect(dropped.statusCode, dropped.body).toBe(201);
  for (let i = 0; ; i++) {
    const r = await ok<Recording>("GET", `/api/library/recordings/${REC}`);
    const jobs = await ok<JobsView>("GET", "/api/jobs");
    if (r.transcript.state === "done" && jobs.lanes.preps.length === 0) break;
    if (i > 800) throw new Error("The set was never heard.");
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  const meta = path.join(store, "library", "devlog", ".meta");
  await mkdir(meta, { recursive: true });
  const curve = new Array<number>(700).fill(0);
  for (let f = 575; f < 600; f++) curve[f] = 0.9;
  await writeFile(path.join(meta, "set.mp4.sounds.u8"), bytesOf([curve, new Array<number>(700).fill(0)]));
  await writeFile(path.join(meta, "set.mp4.people.json"), JSON.stringify({ fps: 30, width: 640, height: 360, parameters: {}, rows: Array.from({ length: 28 * 30 }, (_, frame) => ({ frame, regions: { P1: [160, 18, 320, 324] } })) }));
  const head = (id: string, kind: string, file: string, labels: string[], extra: object) => ({ id, kind, recording: REC, file, labels, made: { capability: id, module: `${id}.fake`, implementation: "fake", version: "1.0.0", params: {}, inputs: [], hash: `h-${id}`, madeAt: "2026-10-29T00:00:00.000Z" }, ...extra });
  await writeFile(
    path.join(meta, "set.mp4.tracks.json"),
    JSON.stringify({ recording: REC, seconds: SECONDS, tracks: [head("sounds", "curve", "set.mp4.sounds.u8", ["Laughter", "Applause"], { hop: 0.04, start: 0, frames: 700 }), head("regions", "regions", "set.mp4.people.json", ["P1"], { fps: 30, sampleFps: 30 })] }),
  );
  await ok("POST", "/api/compositions", { name: "short", shots: [], width: 1080, height: 1920 });
  await ok("POST", "/api/compositions/short/recordings", { recording: REC, span: { from: 0, to: SECONDS } });
  return ok<CompositionDetail>("POST", "/api/compositions/short/formats", { width: 1080, height: 1350, kind: "stills" });
}

/** Renders the carousel and waits for it: its export. */
async function rendered(): Promise<ExportsView["exports"][number]> {
  const jobs = await ok<{ id: string }[]>("POST", "/api/renders", { composition: "short", formats: ["4x5"] });
  for (let i = 0; i < 800; i++) {
    const view = await ok<ExportsView>("GET", "/api/exports?composition=short");
    const found = view.exports.find((e) => e.job === jobs[0]!.id);
    if (found && found.state !== "queued" && found.state !== "rendering") return found;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("The carousel never ended.");
}

const dims = (file: string) => execFileSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height,codec_name", "-of", "csv=p=0", file]).toString().trim();
const folderOf = (e: { render: string | null }) => path.join(store, "renders", "short", "4x5", e.render!);

describe("a short rendered as a carousel", () => {
  it("makes slides of three panels and the line before the laugh alone, 1080x1350 JPEGs under Instagram's limits, listed in Exports", async () => {
    const detail = await shortWithCarousel();
    expect(detail.formats.find((f) => f.id === "4x5")).toMatchObject({ width: 1080, height: 1350, kind: "stills", stills: { perSlide: 3 } });
    expect(detail.captions!.groups.length).toBeGreaterThanOrEqual(7);
    const done = await rendered();
    expect(done, JSON.stringify(done)).toMatchObject({ state: "done", format: "4x5", width: 1080, height: 1350, file: null });
    expect(done.files).toHaveLength(4);
    expect(done.files![0]).toMatch(/^\/api\/renders\/short\/4x5\/.+\/slide-01\.jpg$/);
    const folder = folderOf(done);
    const names = (await readdir(folder)).sort();
    expect(names).toEqual(["render.json", "slide-01.jpg", "slide-02.jpg", "slide-03.jpg", "slide-04.jpg", "stills.json"]);
    expect(names.filter((n) => n.endsWith(".jpg")).length).toBeLessThanOrEqual(CAROUSEL_MAX_SLIDES);
    for (const n of names.filter((f) => f.endsWith(".jpg"))) {
      expect((await stat(path.join(folder, n))).size).toBeLessThan(CAROUSEL_MAX_BYTES);
      expect(dims(path.join(folder, n))).toBe("mjpeg,1080,1350");
    }
    // The slides are served, and stills.json too.
    expect((await call("GET", done.files![0]!.replace("slide-01.jpg", "slide-02.jpg"))).headers["content-type"]).toBe("image/jpeg");
    const stills = JSON.parse(await readFile(path.join(folder, "stills.json"), "utf8")) as { slides: { punchline: boolean; panels: string[] }[]; laughOnset: number; pose: string; panels: Record<string, { text: string; slide: number; time: number; window: [number, number]; how: string; note?: string; candidates: { t: number; blur: number; apex?: number }[] }> };
    expect(stills.slides.map((s) => s.panels.length)).toEqual([3, 3, 3, 1]);
    expect(stills.slides.map((s) => s.punchline)).toEqual([false, false, false, true]);
    expect(stills.laughOnset).toBeCloseTo(23, 1);
    expect(stills.pose).toBe("pose-vision");
    // The punchline is the last group, whose words the laugh followed; each panel's frame is inside its stretch of the recording (the punchline's after the laugh began).
    const groups = detail.captions!.groups;
    expect(stills.slides[3]!.panels).toEqual([groups[9]!.words[0]]);
    // ffmpeg scored every panel's frames (none fell back to the middle of its stretch) and the pose ranked them.
    for (const p of Object.values(stills.panels)) {
      expect(p.time).toBeGreaterThanOrEqual(p.window[0] - 1e-6);
      expect(p.note).toBeUndefined();
      expect(p.candidates.length).toBeGreaterThanOrEqual(2);
      expect(p.candidates.some((c) => c.apex !== undefined)).toBe(true);
    }
    expect(stills.panels[groups[9]!.words[0]!]!.time).toBeGreaterThanOrEqual(23);
    // Two picks on one slide are never within half a second of each other.
    for (const s of stills.slides) {
      const times = s.panels.map((id) => stills.panels[id]!.time).sort((a, b) => a - b);
      for (let i = 1; i < times.length; i++) expect(times[i]! - times[i - 1]!).toBeGreaterThanOrEqual(0.5);
    }
    // The page drawn has each line and four slides; the pose reader was asked of shortlists with the frames either side.
    expect(pages).toHaveLength(1);
    for (const g of groups) expect(pages[0]).toContain(g.text);
    expect(pages[0]!.match(/class="slide clip"/g)).toHaveLength(4);
    // The last slide shows the punchline's line and no other (320), over a frame from once it was said.
    const last = pages[0]!.split('class="slide clip"').at(-1)!;
    expect(last).toContain(groups[9]!.text);
    for (const g of groups.slice(0, 9)) expect(last).not.toContain(`>${g.text}<`);
    expect(stills.panels[groups[9]!.words[0]!]!.time).toBeGreaterThanOrEqual(groups[9]!.start);
    expect(posed.length).toBeGreaterThanOrEqual(10);
  });

  it("changes a slide's text when a caption is edited, and lists both renders", async () => {
    const detail = await shortWithCarousel();
    const first = detail.captions!.groups[0]!;
    await rendered();
    expect(pages[0]).toContain(first.text);
    const edited = await ok<CompositionDetail>("PATCH", "/api/compositions/short/captions", { text: { [first.words[0]!]: "Changed" } });
    expect(edited.captions!.groups[0]!.text).toMatch(/^Changed /);
    const again = await rendered();
    const stills = JSON.parse(await readFile(path.join(folderOf(again), "stills.json"), "utf8")) as { panels: Record<string, { text: string }> };
    expect(stills.panels[first.words[0]!]!.text).toBe(edited.captions!.groups[0]!.text);
    expect(pages[1]).toContain(edited.captions!.groups[0]!.text);
    expect(pages[1]).not.toContain(first.text);
    const view = await ok<ExportsView>("GET", "/api/exports?composition=short");
    expect(view.exports.filter((e) => e.state === "done" && e.format === "4x5").map((e) => e.files!.length)).toEqual([4, 4]);
  });

  it("makes a cut's slides of its source's caption groups in its range, through render_cut, the render saying the cut (349)", async () => {
    const detail = await shortWithCarousel();
    const groups = detail.captions!.groups;
    // A cut of the short from its 3rd caption group to the start of its 7th.
    const { range } = await ok<{ range: { id: string } }>("POST", "/api/compositions/short/cuts/ranges", { name: "Middle", from: groups[2]!.start, to: groups[6]!.start });
    const { jobs } = await ok<{ jobs: { id: string }[] }>("POST", `/api/compositions/short/cuts/ranges/${range.id}/render`, { formats: ["4x5"] });
    let done: ExportsView["exports"][number] | undefined;
    for (let i = 0; i < 800 && !(done && done.state !== "queued" && done.state !== "rendering"); i++) {
      done = (await ok<ExportsView>("GET", "/api/exports?composition=short")).exports.find((e) => e.job === jobs[0]!.id);
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect(done, JSON.stringify(done)).toMatchObject({ state: "done", format: "4x5" });
    const stills = JSON.parse(await readFile(path.join(folderOf(done!), "stills.json"), "utf8")) as { panels: Record<string, { text: string }> };
    expect(Object.keys(stills.panels).sort()).toEqual(groups.slice(2, 6).map((g) => g.words[0]!).sort());
    const record = JSON.parse(await readFile(path.join(folderOf(done!), "render.json"), "utf8")) as { cut?: string; range: unknown; label: string };
    expect(record).toMatchObject({ cut: range.id, range: { from: groups[2]!.start, to: groups[6]!.start }, label: "middle" });
  });

  it("fails with what is wrong, and leaves no folder, for a short with no words", async () => {
    await ok("POST", "/api/compositions", { name: "short", shots: [], width: 1080, height: 1920 });
    await ok("POST", "/api/compositions/short/formats", { width: 1080, height: 1350, kind: "stills" });
    const failed = await rendered();
    expect(failed).toMatchObject({ state: "failed", file: null });
    expect(failed.error).toMatch(/no caption groups/);
    expect(failed.render).toBeNull();
  });

  it("takes a stills format at 1080x1350 only", async () => {
    await ok("POST", "/api/compositions", { name: "short", shots: [], width: 1080, height: 1920 });
    const res = await call("POST", "/api/compositions/short/formats", { width: 1080, height: 1080, kind: "stills" });
    expect(res.statusCode).toBe(400);
  });
});

describe("the carousel workflow node", () => {
  it("adds the stills format to a short that has none, then renders it", async () => {
    await shortWithCarousel();
    await ok("DELETE", "/api/compositions/short/formats/4x5");
    expect((await ok<CompositionDetail>("GET", "/api/compositions/short")).formats.map((f) => f.id)).not.toContain("4x5");
    await ok("PUT", "/api/workflows/carousel-only", { name: "Carousel", inputs: { approved: "approved" }, nodes: [{ id: "carousel", node: "carousel", params: { quality: "draft" } }] });
    let run = await ok<WorkflowRun>("POST", "/api/workflows/carousel-only/run", { startFrom: "carousel", input: { approved: { kind: "approved", id: "short" } } });
    for (let i = 0; run.state === "running"; i++) {
      if (i > 800) throw new Error(`The run never ended: ${JSON.stringify(run.items)}`);
      await new Promise((resolve) => setTimeout(resolve, 25));
      run = await ok<WorkflowRun>("GET", `/api/workflow-runs/${run.id}`);
    }
    expect(run.state, JSON.stringify(run.items)).toBe("done");
    expect((await ok<CompositionDetail>("GET", "/api/compositions/short")).formats.find((f) => f.id === "4x5")).toMatchObject({ width: 1080, height: 1350, kind: "stills" });
    expect((await ok<ExportsView>("GET", "/api/exports?composition=short")).exports.filter((e) => e.state === "done" && e.format === "4x5").map((e) => e.files!.length)).toEqual([4]);
  });
});

describe("the grouping rule", () => {
  const panels = (n: number): Panel[] => Array.from({ length: n }, (_, i) => ({ id: `w${i}`, text: `line ${i}`, recording: REC, from: i * 2, to: i * 2 + 1.5 }));
  const shape = (slides: ReturnType<typeof slidesOf>) => slides.map((s) => s.panels.length);

  it("puts the panel before the laugh alone last and the rest three to a slide", () => {
    const slides = slidesOf(panels(10), { perSlide: 3 }, 12.5);
    expect(shape(slides)).toEqual([3, 3, 3, 1]);
    expect(slides.at(-1)!.panels[0]!.id).toBe("w6");
    // The lines after the laugh keep their place among the rest.
    expect(slides.flatMap((s) => s.panels.map((p) => p.id))).toEqual(["w0", "w1", "w2", "w3", "w4", "w5", "w7", "w8", "w9", "w6"]);
  });

  it("takes the last panel for the punchline when nothing laughed, and the owner's when one is named", () => {
    expect(slidesOf(panels(5), { perSlide: 3 }, null).at(-1)!.panels[0]!.id).toBe("w4");
    expect(slidesOf(panels(5), { perSlide: 3, punchline: "w1" }, null).at(-1)!.panels[0]!.id).toBe("w1");
  });

  it("joins a leftover of one to the slide before as its 4th at three a slide, and shares the last two evenly otherwise", () => {
    expect(shape(slidesOf(panels(8), { perSlide: 3 }, null))).toEqual([3, 4, 1]);
    expect(shape(slidesOf(panels(10), { perSlide: 4 }, null))).toEqual([4, 3, 2, 1]);
  });

  it("leaves a hidden panel out, moves one to the slide asked for, and refuses a move past the 20th slide", () => {
    expect(shape(slidesOf(visiblePanels(panels(8), { perSlide: 3, panels: { w2: { hide: true } } }), { perSlide: 3 }, null))).toEqual([3, 3, 1]);
    const moved = slidesOf(panels(8), { perSlide: 3, panels: { w0: { slide: 2 } } }, null);
    expect(moved.map((s) => s.panels.map((p) => p.id))).toEqual([["w1", "w2"], ["w0", "w3", "w4", "w5", "w6"], ["w7"]]);
    expect(shape(slidesOf(panels(58), { perSlide: 3 }, null))).toHaveLength(20);
    expect(() => slidesOf(panels(58), { perSlide: 3, panels: { w0: { slide: 25 } } }, null)).toThrow(CarouselError);
  });

  it("fits a long short in 20 slides, as few more panels on each as it takes, every line kept in order with the punchline alone last (339)", () => {
    // A 2:11 cut's 87 caption groups made 29 slides at three a slide; at five a slide they make 18, and the punchline's.
    const slides = slidesOf(panels(87), { perSlide: 3 }, null);
    expect(shape(slides)).toEqual([...Array(16).fill(5), 3, 3, 1]);
    expect(slides.flatMap((s) => s.panels.map((p) => p.id))).toEqual(panels(87).map((p) => p.id));
    expect(slides.at(-1)).toMatchObject({ punchline: true, panels: [{ id: "w86" }] });
    expect(shape(slidesOf(panels(60), { perSlide: 3 }, null))).toEqual([...Array(14).fill(4), 3, 1]);
  });
});

describe("who a panel crops on", () => {
  const row = (frame: number, regions: Record<string, number[]>) => ({ frame, regions });

  it("takes the region with the most rows in the window, whichever P, and the larger box on a tie", () => {
    // P1 is absent from the window: P3 is the comedian, not the whole frame.
    const rows = [row(0, { P1: [0, 0, 10, 10] }), row(30, { P3: [200, 50, 400, 400] }), row(40, { P3: [200, 50, 400, 400], P2: [0, 0, 10, 10] })];
    expect(personIn(rows, 30, 1, 2)).toEqual({ p: "P3", box: [200, 50, 400, 400] });
    const tie = [row(30, { P1: [0, 0, 10, 10], P4: [500, 50, 300, 400] })];
    expect(personIn(tie, 30, 1, 2)?.p).toBe("P4");
    expect(personIn([], 30, 1, 2)).toBeNull();
  });
});

describe("a person in a 1080x1920 recording", () => {
  it("is read in pixels, so the panel crop sits on the upper part of the box, inside the frame, and the scored crop with it", () => {
    const frame = { width: 1080, height: 1920 };
    const person = personIn([{ frame: 30, regions: { P1: [400, 846, 594, 850] } }], 30, 1, 2)!.box;
    expect(person).toEqual([400, 846, 594, 850]);
    const [x, y, w, h] = cropFor(frame, null, person, 1080 / 450, 864);
    // The neck sits at y 846 + 0.25 x 850 = 1058.5, 62% of the way down the crop.
    expect(y + h * 0.62).toBeCloseTo(1058.5, -1);
    expect(x + w).toBeLessThanOrEqual(frame.width);
    expect(y + h).toBeLessThanOrEqual(frame.height);
    expect(inFrame(person, frame)).toEqual([400, 846, 594, 850]);
    expect(inFrame([400, 1800, 594, 850], frame)).toEqual([400, 1800, 594, 120]);
    expect(inFrame([0, 4000, 594, 850], frame)).toBeNull();
  });
});

describe("a panel's frame", () => {
  const panel: Panel = { id: "w9", text: "says the Juliet", recording: REC, from: 22.7, to: 23.6 };
  it("is the punchline's reaction from the laugh's onset when the laugh comes after its line begins", () => {
    expect(frameWindow(panel, true, 23, SECONDS)).toEqual({ from: 23, to: 24.5, reaction: true });
  });
  it("is its own line's stretch when the laugh came before it (an owner's punchline earlier than the laugh's line), so no slide shows a frame from before its line is said", () => {
    expect(frameWindow(panel, true, 12, SECONDS)).toEqual({ from: 22.7, to: 23.6, reaction: false });
    expect(frameWindow(panel, false, 23, SECONDS)).toEqual({ from: 22.7, to: 23.6, reaction: false });
  });
});

describe("a caption over no recording", () => {
  it("is no panel, listed with why, and the punchline is the last group that plays", () => {
    const group = (n: number, start: number) => ({ text: `line ${n}`, start, end: start + 1, words: [`w${n}`] });
    const detail = { captions: { groups: [group(0, 1), group(1, 3), group(2, 11)] }, shotsInOrder: [{ slot: "a", recording: REC, start: 0, seconds: 10, head: 0, rate: 1 }] } as never;
    const { panels, left } = panelsOf(detail, () => SECONDS);
    expect(panels.map((p) => p.id)).toEqual(["w0", "w1"]);
    expect(left).toEqual([{ id: "w2", text: "line 2", why: expect.stringContaining("over no recording") }]);
    expect(slidesOf(panels, { perSlide: 3 }, null).at(-1)!.panels[0]!.id).toBe("w1");
  });
});
