import { mkdir, mkdtemp, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { resolveConfig } from "../src/config";
import type { ShotDetail, ShotList } from "@homestudio/contract/api";
import type { Experiment } from "@homestudio/contract";
import { createEngine } from "../src/server";
import { isSafeShotId, NO_CONTEXT, readShotDetail, readShotSummary, recipeLabel, scanShots, shotFile, type ShotContext } from "../src/shots";
import { FakeProducer } from "./fake-producer";
import { makeGroupedProducer, makeProducer, makeStore, manifest } from "./fixtures";

type Producer = ReturnType<typeof resolveConfig>["producers"][number];
let producer: Producer;
let grouped: Producer;

beforeAll(async () => {
  const { project } = await makeProducer();
  producer = resolveConfig({ producers: [{ id: "t", adapter: "unity", path: project }] }, project).producers[0]!;
  const other = await makeGroupedProducer();
  grouped = resolveConfig({ producers: [{ id: "g", adapter: "unity", path: other.project }] }, other.project).producers[0]!;
});

describe("scanShots", () => {
  it("finds every shot folder, including those inside an experiment, and ignores empty and hidden ones", async () => {
    const { shots } = await scanShots(producer);
    expect(shots.map((s) => s.id)).toEqual([
      "alpha", "bad-manifest", "evil", "exp/a", "exp/b", "no-manifest", "short-data", "still-one",
    ]);
  });

  it("tells a clip from a still from neither, by the files in the folder", async () => {
    const { shots } = await scanShots(producer);
    const media = Object.fromEntries(shots.map((s) => [s.id, s.media]));
    expect(media.alpha).toBe("clip");
    expect(media["still-one"]).toBe("still");
  });

  it("reads a healthy shot from its manifest", async () => {
    const alpha = (await scanShots(producer)).shots.find((s) => s.id === "alpha")!;
    expect(alpha).toMatchObject({
      recipeLabel: "Shooting range", width: 1920, height: 1080, fps: 30, frames: 3, health: [], group: null,
    });
    expect(alpha.durationSeconds).toBeCloseTo(0.1);
    expect(alpha.sizeBytes).toBeGreaterThan(10);
  });

  it("flags what is missing as health, derived from the files rather than remembered", async () => {
    const { shots } = await scanShots(producer);
    const codes = (id: string) => shots.find((s) => s.id === id)!.health.map((h) => `${h.level}:${h.code}`);
    expect(codes("no-manifest")).toEqual(["error:no_manifest"]);
    expect(codes("bad-manifest")).toEqual(["error:bad_manifest", "warn:no_data"]);
  });

  it("groups an experiment's shots and attaches the values that made each", async () => {
    const list = await scanShots(producer);
    expect(list.experiments).toEqual([
      {
        id: "exp",
        about: "Two heights.",
        recipe: "turn",
        recipeLabel: "Shooting range",
        defined: "producer",
        cases: ["a", "b"],
        axes: [{ name: "height", parameter: "tuning", values: [1, 2] }],
        shotIds: ["exp/a", "exp/b"],
      },
    ]);
    const b = list.shots.find((s) => s.id === "exp/b")!;
    expect(b).toMatchObject({ group: "exp", name: "b", values: { height: 2 } });
  });
});

describe("grouping", () => {
  const byId = <T extends { id: string }>(list: T[], id: string) => list.find((x) => x.id === id)!;
  const context = (over: Partial<ShotContext> = {}): ShotContext => ({ ...NO_CONTEXT, ...over });
  const coverProof: Experiment = {
    recipe: "cover",
    cases: [
      { name: "a-home-run", set: { fatDrop: 12 } },
      { name: "b-volatile-bat", set: {} },
    ],
  };

  it("gives each shot its case, and calls every shot new until it is kept or dropped", async () => {
    const { shots } = await scanShots(grouped, NO_CONTEXT);
    expect(shots.map((s) => s.review)).toEqual(shots.map(() => "new"));
    expect(byId(shots, "alpha").case).toBeNull();
    expect(byId(shots, "exp/a").case).toBe("a");
    // Filming a case again makes `<case>-2`: the same case.
    expect(byId(shots, "loose-exp/a").case).toBe("a");
    expect(byId(shots, "loose-exp/a-2").case).toBe("a");
    expect(byId(shots, "loose-exp/b").case).toBe("b");
  });

  it("says where each experiment was written and what its cases are, from its definition or else its shots", async () => {
    const { experiments } = await scanShots(grouped, NO_CONTEXT);
    expect(byId(experiments, "exp")).toMatchObject({ defined: "producer", cases: ["a", "b"], recipeLabel: "Shooting range", recipe: "turn" });
    // A folder of shots nobody wrote down: its cases are what its shots are named.
    expect(byId(experiments, "loose-exp")).toMatchObject({ defined: null, cases: ["a", "b"], recipe: null, recipeLabel: "Shooting range", shotIds: ["loose-exp/a", "loose-exp/a-2", "loose-exp/b"] });
  });

  it("carries a review flag through the scan, the summary and the detail", async () => {
    const withFlag = context({ review: { "exp/b": "kept", "loose-exp/a-2": "dropped" } });
    const { shots } = await scanShots(grouped, withFlag);
    expect(byId(shots, "exp/b").review).toBe("kept");
    expect(byId(shots, "exp/a").review).toBe("new");
    expect(byId(shots, "loose-exp/a-2").review).toBe("dropped");
    expect((await readShotSummary(grouped, "exp/b", withFlag))?.review).toBe("kept");
    expect((await readShotDetail(grouped, "exp/b", withFlag))?.shot.review).toBe("kept");
    expect((await readShotDetail(grouped, "alpha", withFlag))?.shot.review).toBe("new");
    // No context: nothing is reviewed.
    expect((await readShotSummary(grouped, "exp/b"))?.review).toBe("new");
  });

  it("reads a folder by HomeStudio's own definition when the store has one: its cases, values and shots", async () => {
    const stored = context({ experiments: new Map([["cover-proof", coverProof]]) });
    const list = await scanShots(grouped, stored);
    expect(byId(list.experiments, "cover-proof")).toMatchObject({
      defined: "store",
      cases: ["a-home-run", "b-volatile-bat"],
      recipe: "cover",
      shotIds: ["cover-proof/a-home-run", "cover-proof/a-home-run-2"],
    });
    for (const id of ["cover-proof/a-home-run", "cover-proof/a-home-run-2"]) {
      expect(byId(list.shots, id)).toMatchObject({ case: "a-home-run", values: { fatDrop: 12 } });
    }
    const detail = (await readShotDetail(grouped, "cover-proof/a-home-run-2", stored))!;
    expect(detail.experiment).toMatchObject({ id: "cover-proof", defined: "store" });
    expect(detail.shot).toMatchObject({ case: "a-home-run", values: { fatDrop: 12 } });
    // The same folder with no definition is only a folder.
    expect(byId((await scanShots(grouped, NO_CONTEXT)).experiments, "cover-proof")).toMatchObject({ defined: null, cases: ["a-home-run"] });
  });

  it("lists a stored experiment that has no folder yet, with the recipe it names", async () => {
    const stored = context({ experiments: new Map([["cover-untried", coverProof]]) });
    const { experiments, shots } = await scanShots(grouped, stored);
    expect(byId(experiments, "cover-untried")).toEqual({
      id: "cover-untried",
      about: null,
      recipe: "cover",
      recipeLabel: "Cover",
      defined: "store",
      cases: ["a-home-run", "b-volatile-bat"],
      axes: [],
      shotIds: [],
    });
    expect(shots.some((s) => s.group === "cover-untried")).toBe(false);
  });

  it("falls back to the folder when a stored definition no longer expands", async () => {
    const twoAxes: Experiment = { recipe: "cover", axes: { a: { size: [1] }, b: { size: [2] } } };
    const { experiments, shots } = await scanShots(grouped, context({ experiments: new Map([["cover-proof", twoAxes]]) }));
    expect(byId(experiments, "cover-proof")).toMatchObject({ defined: "store", cases: ["a-home-run"], shotIds: ["cover-proof/a-home-run", "cover-proof/a-home-run-2"] });
    expect(byId(shots, "cover-proof/a-home-run-2")).toMatchObject({ case: "a-home-run", values: null });
  });
});

describe("a take's shots", () => {
  /** A producer whose shots folder holds a take filmed alone (`demo`) and one filmed as case `a` of `steps-exp`. */
  async function takeProducer(): Promise<Producer> {
    const project = await realpath(await mkdtemp(path.join(tmpdir(), "homestudio-takes-")));
    const shots = path.join(project, "video", "shots");
    const land = async (id: string, take: string, clip: string, parameters: Record<string, unknown>) => {
      const dir = path.join(shots, ...id.split("/"));
      await mkdir(dir, { recursive: true });
      await writeFile(path.join(dir, "manifest.json"), JSON.stringify(manifest({ take, clip: { name: clip, title: clip }, parameters: { ...parameters, clip } })));
      await writeFile(path.join(dir, "clip.mp4"), "0123456789");
    };
    for (const clip of ["pick-and-play", "again"]) {
      await land(`demo-${clip}`, "demo", clip, {});
      await land(`steps-exp/a-${clip}`, "a", clip, { speed: 2 });
      await land(`steps-exp/a-2-${clip}`, "a-2", clip, { speed: 2 });
      await land(`loose-takes/b-${clip}`, "b", clip, {});
      await land(`loose-takes/b-2-${clip}`, "b-2", clip, {});
    }
    // Case `a` filmed again with its clip set: one shot, in the job's own folder, naming no take.
    await land("steps-exp/a-3", "", "again", { speed: 2 });
    return resolveConfig({ producers: [{ id: "k", adapter: "unity", path: project }] }, project).producers[0]!;
  }
  const stepsExp: Experiment = { recipe: "steps", cases: [{ name: "a", set: { speed: 2 } }] };
  const byId = <T extends { id: string }>(list: T[], id: string) => list.find((x) => x.id === id)!;

  it("reads each as its take's clip: a take of an experiment's case is that case's, its clip named, not a case of its own", async () => {
    const takes = await takeProducer();
    const context: ShotContext = { ...NO_CONTEXT, experiments: new Map([["steps-exp", stepsExp]]) };
    const { shots, experiments } = await scanShots(takes, context);

    expect(byId(shots, "demo-again")).toMatchObject({ group: null, case: null, take: "demo", clip: "again" });
    expect(byId(shots, "steps-exp/a-pick-and-play")).toMatchObject({ case: "a", take: "a", clip: "pick-and-play", values: { speed: 2, clip: "pick-and-play" } });
    // A take of the case filmed again is still the case's.
    expect(byId(shots, "steps-exp/a-2-again")).toMatchObject({ case: "a", take: "a-2", clip: "again", values: { speed: 2, clip: "again" } });
    expect(byId(experiments, "steps-exp").cases).toEqual(["a"]);
    // A folder nobody wrote down lists its cases by its takes, not by its clips' folders.
    expect(byId(experiments, "loose-takes").cases).toEqual(["b"]);
    expect(byId(shots, "loose-takes/b-again")).toMatchObject({ case: "b", take: "b", clip: "again" });
    // There too, a take of the case filmed again is the case's.
    expect(byId(shots, "loose-takes/b-2-again")).toMatchObject({ case: "b", take: "b-2", clip: "again" });
    // One clip of a take filmed alone is that clip of its case.
    expect(byId(shots, "steps-exp/a-3")).toMatchObject({ case: "a", take: null, clip: "again", values: { speed: 2 } });

    expect((await readShotSummary(takes, "steps-exp/a-again", context))).toMatchObject({ case: "a", clip: "again" });
    expect((await readShotDetail(takes, "steps-exp/a-again", context))?.shot).toMatchObject({ case: "a", clip: "again" });
  });

  it("is no take's for a shot filmed alone", async () => {
    const { shots } = await scanShots(grouped, NO_CONTEXT);
    expect(byId(shots, "exp/a")).toMatchObject({ take: null, clip: null });
  });
});

describe("readShotDetail", () => {
  it("summarises the data track's columns so the UI knows what can be plotted", async () => {
    const detail = (await readShotDetail(producer, "alpha"))!;
    expect(detail.rows).toBe(3);
    const col = Object.fromEntries(detail.columns.map((c) => [c.name, c]));
    expect(col.x).toMatchObject({ type: "number", min: 1, max: 3, constant: false });
    expect(col.up).toMatchObject({ type: "boolean", constant: false });
    expect(col.tag).toMatchObject({ type: "text", constant: true });
    expect(col.regions).toMatchObject({ type: "object", constant: true });
    expect(detail.shot.health).toEqual([]);
  });

  it("warns when the data track and the manifest disagree on the frame count", async () => {
    const detail = (await readShotDetail(producer, "short-data"))!;
    expect(detail.shot.health.map((h) => h.code)).toEqual(["rows_differ"]);
  });

  it("carries the experiment a shot belongs to", async () => {
    const detail = (await readShotDetail(producer, "exp/a"))!;
    expect(detail.experiment?.id).toBe("exp");
    expect(detail.shot.values).toEqual({ height: 1 });
  });

  it("is null for something that is not a shot", async () => {
    expect(await readShotDetail(producer, "empty")).toBeNull();
    expect(await readShotDetail(producer, "missing")).toBeNull();
    expect(await readShotDetail(producer, "../..")).toBeNull();
  });
});

describe("what leaves the shots folder", () => {
  it("accepts ids of one or two plain folder names only", () => {
    for (const ok of ["cover", "exp/a", "character-height-1.6_loadout-bat"]) expect(isSafeShotId(ok), ok).toBe(true);
    for (const bad of ["", "..", "../x", "a/../b", "a//b", "a/b/c", ".hidden", "a\\b", "a/.."]) {
      expect(isSafeShotId(bad), bad).toBe(false);
    }
  });

  it("serves a shot's own files, and nothing a symlink points to outside", async () => {
    expect(await shotFile(producer, "alpha", "clip")).toMatch(/alpha[\\/]clip\.mp4$/);
    expect(await shotFile(producer, "alpha", "still")).toBeNull();
    expect(await shotFile(producer, "evil", "clip")).toBeNull();
  });
});

describe("recipeLabel", () => {
  it("makes a script path readable", () => {
    expect(recipeLabel("Assets/Scripts/Editor/Cli/Shots/Recipes/ShootingRange.cs")).toBe("Shooting range");
    expect(recipeLabel("Assets/Scripts/Editor/Cli/Shots/Recipes/Cover.cs")).toBe("Cover");
    expect(recipeLabel("tools/make-fixture-shot.mjs")).toBe("Make fixture shot");
    expect(recipeLabel("cover")).toBe("Cover");
  });
});

describe("producer label and result", () => {
  it("answers label and result on /api/shots and /api/shot for a take landed by the film queue, and drops an unknown result word with a problem", async () => {
    const dir = await realpath(await mkdtemp(path.join(tmpdir(), "homestudio-shots-result-")));
    const shotsDir = path.join(dir, "video", "shots");
    await mkdir(shotsDir, { recursive: true });

    const fake = new FakeProducer({ active: 0, peak: 0, log: [] }, "game");
    fake.filmAnswer = async (req) => {
      await mkdir(req.folder, { recursive: true });
      const isBad = req.parameters.bad === true;
      const m = manifest({
        recipe: req.recipe,
        parameters: req.parameters,
        label: isBad ? "Broken Word" : "Blast on Bat",
        result: isBad
          ? ({ status: "exploded", note: "unknown word" } as unknown as { status: "worked" })
          : { status: "worked", note: "knocked dummy 2.4 m" },
      });
      await writeFile(path.join(req.folder, "manifest.json"), JSON.stringify(m));
      await writeFile(path.join(req.folder, "clip.mp4"), "fake-mp4");
      await writeFile(path.join(req.folder, "data.json"), JSON.stringify([{ frame: 0, t: 0 }, { frame: 1, t: 0.033 }, { frame: 2, t: 0.066 }]));
      return { state: "done", folder: req.folder, manifest: m };
    };

    const config = resolveConfig(
      { port: 80, store: await makeStore(), producers: [{ id: "game", adapter: "fake", path: dir, shotsDir }] },
      dir,
      { HOMESTUDIO_FFMPEG: "homestudio-no-such-ffmpeg" },
    );
    const engine = await createEngine({ config, adapters: { fake: { create: () => fake } }, commitOf: async () => null });
    try {
      const goodJob = await engine.app.inject({
        method: "POST",
        url: "/api/films",
        payload: { producer: "game", recipe: "pair", parameters: { card: "Blast" }, shot: "blast-bat" },
      });
      expect(goodJob.statusCode).toBe(202);
      const badJob = await engine.app.inject({
        method: "POST",
        url: "/api/films",
        payload: { producer: "game", recipe: "pair", parameters: { bad: true }, shot: "unknown-word" },
      });
      expect(badJob.statusCode).toBe(202);

      // Wait for both film jobs to finish landing on disk.
      const waitDone = async () => {
        for (let i = 0; i < 100; i++) {
          const jobs = (await engine.app.inject({ method: "GET", url: "/api/films" })).json() as { state: string }[];
          if (jobs.length >= 2 && jobs.every((j) => j.state === "done")) return;
          await new Promise((r) => setTimeout(r, 10));
        }
        throw new Error("film jobs did not settle");
      };
      await waitDone();

      const listRes = await engine.app.inject({ method: "GET", url: "/api/shots?producer=game" });
      expect(listRes.statusCode).toBe(200);
      const list = listRes.json() as ShotList;

      const good = list.shots.find((s) => s.id === "blast-bat")!;
      expect(good.label).toBe("Blast on Bat");
      expect(good.result).toEqual({ status: "worked", note: "knocked dummy 2.4 m" });
      expect(good.health).toEqual([]);

      const bad = list.shots.find((s) => s.id === "unknown-word")!;
      expect(bad.label).toBe("Broken Word");
      expect(bad.result).toBeNull();
      expect(bad.health.map((h) => `${h.level}:${h.code}`)).toEqual(["warn:bad_result"]);

      const detailRes = await engine.app.inject({ method: "GET", url: "/api/shot?producer=game&id=blast-bat" });
      expect(detailRes.statusCode).toBe(200);
      const detail = detailRes.json() as ShotDetail;
      expect(detail.shot.label).toBe("Blast on Bat");
      expect(detail.shot.result).toEqual({ status: "worked", note: "knocked dummy 2.4 m" });
      expect(detail.manifest?.label).toBe("Blast on Bat");
      expect(detail.manifest?.result).toEqual({ status: "worked", note: "knocked dummy 2.4 m" });

      const badDetailRes = await engine.app.inject({ method: "GET", url: "/api/shot?producer=game&id=unknown-word" });
      expect(badDetailRes.statusCode).toBe(200);
      const badDetail = badDetailRes.json() as ShotDetail;
      expect(badDetail.shot.result).toBeNull();
      expect(badDetail.manifest?.result).toBeUndefined();
      expect(badDetail.shot.health.map((h) => h.code)).toContain("bad_result");
    } finally {
      await engine.close();
    }
  });
});
