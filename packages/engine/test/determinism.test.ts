import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { DeterminismReport } from "@homestudio/contract/api";
import { compareFilms, determinismReport, driftOf, parseSsim, reportMarkdown, filmsOf, viewOf } from "../src/determinism";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

const row = (frame: number, patch: Record<string, unknown> = {}) => ({ frame, fatAcross: 1.25, fatUp: 0.5, fatGrounded: true, regions: { p1: [10, 20, 30, 40], p3: null }, ...patch });

const hasFfmpeg = (() => {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

/** A film's folder: its data track, a manifest, and a tiny clip of ffmpeg's test pattern (`pattern` picks which). */
async function film(shots: string, id: string, rows: unknown[], pattern = "testsrc", parameters?: Record<string, unknown>) {
  const dir = path.join(shots, id);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "data.json"), JSON.stringify(rows));
  await writeFile(path.join(dir, "manifest.json"), JSON.stringify({ recipe: "Assets/Recipes/Cover.cs", filmedAt: "2026-10-05T00:00:00Z", ...(parameters ? { parameters } : {}) }));
  if (hasFfmpeg) execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-f", "lavfi", "-i", `${pattern}=size=64x64:rate=10:duration=0.5`, "-pix_fmt", "yuv420p", path.join(dir, "clip.mp4")]);
  else await writeFile(path.join(dir, "clip.mp4"), "not a clip");
}

describe("two films' data tracks", () => {
  it("match within a millimetre and a pixel, and say which columns drift, from where and by how much", () => {
    const a = [row(0), row(1), row(2)];
    expect(driftOf(a, [row(0), row(1, { fatAcross: 1.2504 }), row(2)])).toEqual([]);
    const drift = driftOf(a, [row(0), row(1, { fatAcross: 1.26, regions: { p1: [10, 23, 30, 40], p3: null } }), row(2, { fatAcross: 1.27, fatGrounded: false })]);
    expect(drift).toEqual([
      { name: "fatAcross", rows: 2, most: expect.closeTo(0.02, 6), firstFrame: 1 },
      { name: "regions.p1", rows: 1, most: 3, firstFrame: 1 },
      { name: "fatGrounded", rows: 1, most: null, firstFrame: 2 },
    ]);
  });

  it("are matched by frame, not by position in the file", () => {
    expect(driftOf([row(0), row(1)], [row(1), row(0)])).toEqual([]);
  });
});

describe("ffmpeg's SSIM lines", () => {
  it("read as the mean, the worst frame and where it is", () => {
    const text = "n:1 Y:1.000 U:1.000 V:1.000 All:1.000000 (inf)\nn:2 Y:0.98 U:0.99 V:0.99 All:0.981000 (17.2)\nn:3 Y:0.99 U:0.99 V:0.99 All:0.995000 (23.0)\n";
    expect(parseSsim(text)).toEqual({ ssim: expect.closeTo((1 + 0.981 + 0.995) / 3, 6), worst: 0.981, worstFrame: 1, frames: 3 });
    expect(parseSsim("nothing")).toBeNull();
  });
});

describe("a case's films", () => {
  it("are its first folder and the -2, -3 beside it; a -2 alone is a case of that name", async () => {
    const shots = await mkdtemp(path.join(tmpdir(), "homestudio-second-films-"));
    for (const id of ["exp/cover", "exp/cover-2", "exp/cover-3", "exp/range", "exp/forge-2"]) await film(shots, id, [row(0)]);
    await mkdir(path.join(shots, "exp", "half"), { recursive: true });
    const cases = await filmsOf(shots);
    expect(cases.map((c) => [c.case, c.films])).toEqual([
      ["exp/cover", ["exp/cover", "exp/cover-2", "exp/cover-3"]],
      ["exp/forge-2", ["exp/forge-2"]],
      ["exp/range", ["exp/range"]],
    ]);
    expect(cases[0]!.recipe).toBe("Assets/Recipes/Cover.cs");
  });

  it("are, for a take, each clip's: a second take's shot paired with the first's of the same clip", async () => {
    const shots = await mkdtemp(path.join(tmpdir(), "homestudio-second-takes-"));
    for (const [take, clip] of [["a", "pick-and-play"], ["a", "again"], ["a-2", "pick-and-play"], ["a-2", "again"]] as const) {
      await film(shots, `exp/${take}-${clip}`, [row(0)], "testsrc", { clip });
      const file = path.join(shots, "exp", `${take}-${clip}`, "manifest.json");
      await writeFile(file, JSON.stringify({ ...JSON.parse(await readFile(file, "utf8")), take, clip: { name: clip } }));
    }
    const cases = await filmsOf(shots);
    expect(cases.map((c) => [c.case, c.films])).toEqual([
      ["exp/a · again", ["exp/a-again", "exp/a-2-again"]],
      ["exp/a · pick-and-play", ["exp/a-pick-and-play", "exp/a-2-pick-and-play"]],
    ]);
  });
});

describe.skipIf(!hasFfmpeg)("two films compared", () => {
  it("pass when the clips and data match, and fail on a different picture or a drifting body", async () => {
    const shots = await mkdtemp(path.join(tmpdir(), "homestudio-same-"));
    await film(shots, "exp/a", [row(0), row(1)]);
    await film(shots, "exp/a-2", [row(0), row(1)]);
    await film(shots, "exp/a-3", [row(0), row(1, { fatUp: 0.6 })], "testsrc2");
    const same = await compareFilms(shots, "exp/a", "exp/a-2", "ffmpeg");
    expect(same).toMatchObject({ passed: true, frames: { ssim: 1, frames: 5, passed: true }, data: { drift: [], passed: true } });
    const other = await compareFilms(shots, "exp/a", "exp/a-3", "ffmpeg");
    expect(other.passed).toBe(false);
    expect(other.frames).toMatchObject({ passed: false });
    expect(other.data).toMatchObject({ drift: [{ name: "fatUp", rows: 1 }] });

    const report = await determinismReport("t", shots, "ffmpeg");
    expect(report.cases).toEqual([expect.objectContaining({ case: "exp/a", passed: false })]);
    const md = reportMarkdown(report);
    expect(md).toContain("**0 of 1 cases film the same.**");
    expect(md).toContain("`fatUp` drifts on 1 rows from frame 1, by up to 0.1");
  });
});

describe("a view check", () => {
  const views = { wide: { size: "3840x2160", camBack: 7.5 }, tall: { size: "1080x1920", camBack: 9 } };

  it("names a film's view by the values its manifest holds", () => {
    expect(viewOf({ size: "1080x1920", camBack: 9, round: "Hook" }, views)).toBe("tall");
    expect(viewOf({ size: "1080x1920", camBack: 8 }, views)).toBeNull();
    expect(viewOf({ size: "1080x1920" }, undefined)).toBeUndefined();
    expect(viewOf({}, {})).toBeUndefined();
  });

  it("compares two views of one case by their data tracks alone, and a drifting body still fails", async () => {
    const shots = await mkdtemp(path.join(tmpdir(), "homestudio-views-"));
    await film(shots, "exp/a", [row(0), row(1)], "testsrc", { size: "3840x2160", camBack: 7.5, round: "Hook" });
    await film(shots, "exp/a-2", [row(0), row(1)], "testsrc2", { size: "1080x1920", camBack: 9, round: "Hook" });
    await film(shots, "exp/b", [row(0), row(1)], "testsrc", { size: "3840x2160", camBack: 7.5 });
    await film(shots, "exp/b-2", [row(0), row(1, { fatUp: 0.6 })], "testsrc", { size: "1080x1920", camBack: 9 });
    const report = await determinismReport("t", shots, "ffmpeg", undefined, undefined, (e) => (e === "exp" ? views : undefined));
    const [a, b] = report.cases;
    expect(a).toMatchObject({ case: "exp/a", passed: true });
    expect(a!.comparisons[0]).toMatchObject({ views: { a: "wide", b: "tall" }, frames: { skipped: expect.stringContaining("wide, tall") }, passed: true });
    expect(b).toMatchObject({ case: "exp/b", passed: false });
    expect(b!.comparisons[0]!.data).toMatchObject({ drift: [{ name: "fatUp" }] });
    expect(reportMarkdown(report)).toContain("view check");
  });
});

describe("POST /api/determinism", () => {
  let engine: Engine | undefined;
  afterEach(async () => engine?.close());

  it("reports on the producer's shots and keeps the report in the store", async () => {
    const made = await makeProducer();
    const store = await makeStore();
    await film(made.shots, "proof/one", [row(0)]);
    await film(made.shots, "proof/one-2", [row(0)]);
    const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project);
    engine = await createEngine({ config, adapters: { fake: { create: () => new FakeProducer({ active: 0, peak: 0, log: [] }, "t") } }, commitOf: async () => null });
    const res = await engine.app.inject({ method: "POST", url: "/api/determinism", payload: { producer: "t", experiments: ["proof"] } });
    expect(res.statusCode).toBe(200);
    const report = res.json() as DeterminismReport;
    expect(report.cases.map((c) => c.case)).toEqual(["proof/one"]);
    expect(report.file).toMatch(/^reports\/determinism-t-.*\.md$/);
    expect(existsSync(path.join(store, report.file!))).toBe(true);
    expect(await readFile(path.join(store, report.file!), "utf8")).toContain("proof/one");
    expect((await engine.app.inject({ method: "POST", url: "/api/determinism", payload: { producer: "nope" } })).statusCode).toBe(404);
  });
});
