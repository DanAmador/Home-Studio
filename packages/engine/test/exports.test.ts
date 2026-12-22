import { mkdir, mkdtemp, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { ExportShot, LinkedFootage, RenderJob, RenderRecord, ShotLineage } from "@homestudio/contract/api";
import type { ResolvedProducer } from "../src/config";
import { listExports, readExport, shotLineages, zipEntries, type ExportSources } from "../src/exports";
import { manifest } from "./fixtures";

const shotOf = (shot: string, start = 0): RenderRecord["shots"][number] => ({ slot: `s-${shot}`, producer: "arcade", shot, start, seconds: 4, filmedAt: "2026-10-01T10:00:00.000Z" });

const recordOf = (over: Partial<RenderRecord>): RenderRecord => ({
  version: 1,
  id: "20261005-121900",
  composition: "teaser",
  label: null,
  file: "render.mp4",
  bytes: 1234,
  width: 1920,
  height: 1080,
  seconds: 8,
  quality: "looks",
  format: "16x9",
  batch: null,
  shots: [shotOf("alpha"), shotOf("beta", 4)],
  commits: { homestudio: "hs1", edit: "e-1", producers: { arcade: "sk1" } },
  hyperframes: "0.8.82",
  startedAt: "2026-10-05T12:19:00.000Z",
  renderSeconds: 12.5,
  ...over,
});

const jobOf = (over: Partial<RenderJob>): RenderJob => ({
  kind: "render",
  lane: "renders",
  id: "job-1",
  composition: "teaser",
  label: null,
  render: null,
  state: "queued",
  progress: null,
  error: null,
  quality: "looks",
  format: "16x9",
  range: null,
  batch: null,
  requestedBy: "ui",
  worker: "renderer",
  commits: { homestudio: "hs1" },
  enqueuedAt: "2026-10-05T12:18:00.000Z",
  startedAt: null,
  endedAt: null,
  ...over,
});

/** A renders folder holding these records, each under `<composition>/<format>/<id>/render.json` (`<composition>/<id>` for a null format). */
async function renders(records: RenderRecord[]): Promise<string> {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "homestudio-exports-")));
  for (const r of records) {
    const folder = path.join(root, r.composition, r.format ?? "", r.id);
    await mkdir(folder, { recursive: true });
    await writeFile(path.join(folder, "render.json"), JSON.stringify(r));
  }
  return root;
}

const sources = (root: string, jobs: RenderJob[] = [], over: Partial<ExportSources> = {}): ExportSources => ({
  root,
  titles: new Map([["teaser", "The teaser"], ["trailer", "The trailer"]]),
  jobs,
  ...over,
});

const lineageOf = (over: Partial<ShotLineage> = {}): ShotLineage => ({
  found: true,
  recipe: "rooftop",
  recipeLabel: "Rooftop",
  experiment: "rooftop-proof",
  case: "a-floated",
  take: null,
  clip: null,
  parameters: { seconds: 6 },
  values: null,
  commit: "c1",
  filmedAt: "2026-10-01T10:00:00.000Z",
  ...over,
});

describe("listing exports", () => {
  it("lists every composition's renders, newest first, each with its mp4's URL and title", async () => {
    const root = await renders([
      recordOf({ id: "20261005-121900", startedAt: "2026-10-05T12:19:00.000Z" }),
      recordOf({ id: "20261006-090000", composition: "trailer", format: "9x16", width: 1080, height: 1920, startedAt: "2026-10-06T09:00:00.000Z", label: "final" }),
      recordOf({ id: "20261004-080000", format: null, startedAt: "2026-10-04T08:00:00.000Z" }),
    ]);
    const { exports, total } = await listExports(sources(root));
    expect(total).toBe(3);
    expect(exports.map((e) => e.id)).toEqual(["trailer/9x16/20261006-090000", "teaser/16x9/20261005-121900", "teaser/20261004-080000"]);
    expect(exports[0]).toMatchObject({
      composition: "trailer",
      title: "The trailer",
      format: "9x16",
      render: "20261006-090000",
      label: "final",
      state: "done",
      width: 1080,
      height: 1920,
      seconds: 8,
      bytes: 1234,
      file: "/api/renders/trailer/9x16/20261006-090000/render.mp4",
      renderSeconds: 12.5,
      hyperframes: "0.8.82",
      job: null,
      requestedBy: null,
    });
    // Made before formats: no format in its id or its URL.
    expect(exports[2]).toMatchObject({ format: null, file: "/api/renders/teaser/20261004-080000/render.mp4" });
    expect(exports[0]!.commits).toEqual({ homestudio: "hs1", edit: "e-1", producers: { arcade: "sk1" } });
  });

  it("lists a render's shots as the composition placed them, with no lineage unless asked", async () => {
    const root = await renders([recordOf({})]);
    const { exports } = await listExports(sources(root));
    expect(exports[0]!.shots.map((s) => [s.slot, s.producer, s.shot, s.start, s.seconds])).toEqual([["s-alpha", "arcade", "alpha", 0, 4], ["s-beta", "arcade", "beta", 4, 4]]);
    expect(exports[0]!.shots[0]).not.toHaveProperty("lineage");
  });

  it("says the composition is gone with a null title, and an empty folder lists nothing", async () => {
    const root = await renders([recordOf({ composition: "old-cut" })]);
    expect((await listExports(sources(root))).exports[0]).toMatchObject({ composition: "old-cut", title: null });
    const empty = await realpath(await mkdtemp(path.join(tmpdir(), "homestudio-exports-")));
    expect(await listExports(sources(path.join(empty, "missing")))).toEqual({ exports: [], total: 0 });
  });

  it("joins a render with the job that made it, once the engine still remembers the job", async () => {
    const root = await renders([recordOf({})]);
    const job = jobOf({ id: "job-9", state: "done", render: "20261005-121900", requestedBy: "agent", enqueuedAt: "2026-10-05T12:18:30.000Z", endedAt: "2026-10-05T12:19:13.000Z", startedAt: "2026-10-05T12:19:00.000Z" });
    const { exports } = await listExports(sources(root, [job]));
    expect(exports).toHaveLength(1);
    expect(exports[0]).toMatchObject({ id: "teaser/16x9/20261005-121900", job: "job-9", requestedBy: "agent", enqueuedAt: "2026-10-05T12:18:30.000Z", endedAt: "2026-10-05T12:19:13.000Z" });
  });

  it("lists what is waiting, running, failed or cancelled as its job, and leaves out a done job whose render was deleted", async () => {
    const root = await renders([recordOf({})]);
    const jobs = [
      jobOf({ id: "run", state: "rendering", render: "20261007-100000", startedAt: "2026-10-07T10:00:00.000Z", progress: { percent: 40, phase: "Capturing" } }),
      jobOf({ id: "wait", state: "queued", format: "9x16" }),
      jobOf({ id: "bad", state: "failed", error: "ffmpeg ended with 1", enqueuedAt: "2026-10-06T08:00:00.000Z", endedAt: "2026-10-06T08:01:00.000Z" }),
      jobOf({ id: "off", state: "cancelled", enqueuedAt: "2026-10-06T07:00:00.000Z", endedAt: "2026-10-06T07:00:05.000Z" }),
      jobOf({ id: "gone", state: "done", render: "20261001-000000", endedAt: "2026-10-01T00:01:00.000Z" }),
    ];
    const { exports } = await listExports(sources(root, jobs));
    // The running one, then the queue, then the rest newest first.
    expect(exports.map((e) => [e.id, e.state])).toEqual([
      ["run", "rendering"],
      ["wait", "queued"],
      ["bad", "failed"],
      ["off", "cancelled"],
      ["teaser/16x9/20261005-121900", "done"],
    ]);
    expect(exports[0]).toMatchObject({ job: "run", render: "20261007-100000", progress: { percent: 40, phase: "Capturing" }, file: null, bytes: null, shots: [] });
    expect(exports[2]).toMatchObject({ job: "bad", error: "ffmpeg ended with 1", render: null, file: null });
  });

  it("leaves out a failed or cancelled job that a retry has taken up, whatever the retry has come to", async () => {
    const root = await renders([]);
    const jobs = [
      jobOf({ id: "bad", state: "failed", enqueuedAt: "2026-10-06T08:00:00.000Z", endedAt: "2026-10-06T08:01:00.000Z" }),
      jobOf({ id: "off", state: "cancelled", enqueuedAt: "2026-10-06T07:00:00.000Z", endedAt: "2026-10-06T07:00:05.000Z" }),
      jobOf({ id: "again", state: "failed", retryOf: "bad", enqueuedAt: "2026-10-06T09:00:00.000Z", endedAt: "2026-10-06T09:01:00.000Z" }),
      jobOf({ id: "third", state: "queued", retryOf: "again", enqueuedAt: "2026-10-06T10:00:00.000Z" }),
    ];
    const { exports } = await listExports(sources(root, jobs));
    // `bad` was tried again as `again`, which was tried again as `third`: only the one still in play and the untried one show.
    expect(exports.map((e) => e.id)).toEqual(["third", "off"]);
  });

  it("lists the workflow run that made a render, from its render.json or its job, and null for one not made by a run", async () => {
    const root = await renders([
      recordOf({ id: "20261005-000001", run: "run-1" }),
      recordOf({ id: "20261005-000002" }),
    ]);
    const { exports } = await listExports(sources(root, [jobOf({ id: "j-queued", run: "run-2" }), jobOf({ id: "j-plain", label: "plain" })]));
    const runOf = Object.fromEntries(exports.map((e) => [e.id, e.run]));
    expect(runOf).toMatchObject({ "teaser/16x9/20261005-000001": "run-1", "teaser/16x9/20261005-000002": null, "j-queued": "run-2", "j-plain": null });
  });

  it("keeps only what one workflow run made when asked for its `run`, jobs included", async () => {
    const root = await renders([recordOf({ id: "20261005-000001", run: "run-1" }), recordOf({ id: "20261005-000002", run: "run-2" }), recordOf({ id: "20261005-000003" })]);
    const jobs = [jobOf({ id: "j-queued", run: "run-1" }), jobOf({ id: "j-other", run: "run-2" })];
    const { exports, total } = await listExports(sources(root, jobs), { run: "run-1" });
    expect(exports.map((e) => e.id)).toEqual(["j-queued", "teaser/16x9/20261005-000001"]);
    expect(total).toBe(2);
    expect((await listExports(sources(root, jobs), { run: "no-such-run" })).total).toBe(0);
  });

  it("names a zip's files readably: an mp4 as composition-format, a carousel's slides in a folder, a repeat with -2, and nothing that isn't done", async () => {
    const root = await renders([
      recordOf({ id: "20261005-000001" }),
      recordOf({ id: "20261005-000002" }),
      recordOf({ id: "20261005-000003", composition: "trailer", format: "1x1", file: null, files: ["slide-1.jpg", "slide-2.jpg"] }),
      recordOf({ id: "20261005-000004", composition: "trailer", format: null }),
    ]);
    const { exports } = await listExports(sources(root, [jobOf({ id: "j-queued" })]));
    const entries = zipEntries(root, exports);
    expect(entries.map((e) => e.name).sort()).toEqual(["teaser-16x9-2.mp4", "teaser-16x9.mp4", "trailer-1x1/slide-1.jpg", "trailer-1x1/slide-2.jpg", "trailer-cut.mp4"]);
    const mp4 = entries.find((e) => e.name === "trailer-cut.mp4")!;
    expect(mp4.file).toBe(path.join(root, "trailer", "20261005-000004", "render.mp4"));
    expect(entries.find((e) => e.name === "trailer-1x1/slide-2.jpg")!.file).toBe(path.join(root, "trailer", "1x1", "20261005-000003", "slide-2.jpg"));
  });

  it("says what made a render (352): its render.json's; one a run made before that was kept is the run's; any other older one says nothing", async () => {
    const root = await renders([
      recordOf({ id: "20261005-000001", run: "run-1" }),
      recordOf({ id: "20261005-000002" }),
      recordOf({ id: "20261005-000003", madeBy: { by: "claude", at: "2026-11-01T10:00:00.000Z", tool: "render" } }),
    ]);
    const { exports } = await listExports(sources(root, []));
    const madeOf = Object.fromEntries(exports.map((e) => [e.id, e.madeBy ?? null]));
    expect(madeOf["teaser/16x9/20261005-000001"]).toMatchObject({ by: "run", run: "run-1" });
    expect(madeOf["teaser/16x9/20261005-000002"]).toBeNull();
    expect(madeOf["teaser/16x9/20261005-000003"]).toEqual({ by: "claude", at: "2026-11-01T10:00:00.000Z", tool: "render" });
  });

  it("filters by composition, format, state, batch and start, and limits after counting", async () => {
    const root = await renders([
      recordOf({ id: "20261005-000001", batch: "b1", format: "16x9", startedAt: "2026-10-05T00:00:01.000Z" }),
      recordOf({ id: "20261005-000001", batch: "b1", format: "9x16", startedAt: "2026-10-05T00:00:01.000Z" }),
      recordOf({ id: "20261003-000000", composition: "trailer", batch: "b2", startedAt: "2026-10-03T00:00:00.000Z" }),
    ]);
    const jobs = [jobOf({ id: "bad", state: "failed", composition: "trailer", enqueuedAt: "2026-10-04T00:00:00.000Z", endedAt: "2026-10-04T00:00:30.000Z" })];
    const ids = async (query: Parameters<typeof listExports>[1]) => (await listExports(sources(root, jobs), query)).exports.map((e) => e.id);

    expect(await ids({ composition: "trailer" })).toEqual(["bad", "trailer/16x9/20261003-000000"]);
    expect(await ids({ format: "9x16" })).toEqual(["teaser/9x16/20261005-000001"]);
    expect(await ids({ state: "failed" })).toEqual(["bad"]);
    expect(await ids({ batch: "b1" })).toHaveLength(2);
    expect(await ids({ since: "2026-10-04T00:00:00.000Z" })).toHaveLength(3);
    const limited = await listExports(sources(root, jobs), { limit: 2 });
    expect([limited.exports.length, limited.total]).toEqual([2, 4]);
  });
});

describe("lineage", () => {
  it("is asked once for the shots of the exports listed, and set on each shot", async () => {
    const root = await renders([recordOf({}), recordOf({ id: "20261006-000000", format: "9x16", startedAt: "2026-10-06T00:00:00.000Z" })]);
    const asked = vi.fn(async (refs: { producer: string; shot: string }[]) => new Map(refs.map((r) => [`${r.producer}/${r.shot}`, lineageOf({ recipe: `recipe-of-${r.shot}` })])));
    const { exports } = await listExports(sources(root, [], { lineage: asked }), { lineage: true });
    expect(asked).toHaveBeenCalledTimes(1);
    // Two exports, two shots each, but only two distinct shots.
    expect(asked.mock.calls[0]![0].map((r) => r.shot).sort()).toEqual(["alpha", "beta"]);
    const shots = exports.flatMap((e) => e.shots) as Required<ExportShot>[];
    expect(shots.map((s) => s.lineage.recipe)).toEqual(["recipe-of-alpha", "recipe-of-beta", "recipe-of-alpha", "recipe-of-beta"]);
  });

  it("is a shot that isn't found when its producer answers nothing for it", async () => {
    const root = await renders([recordOf({})]);
    const { exports } = await listExports(sources(root, [], { lineage: async () => new Map() }), { lineage: true });
    expect(exports[0]!.shots[0]!.lineage).toEqual({ found: false, recipe: null, recipeLabel: null, experiment: null, case: null, take: null, clip: null, parameters: null, values: null, commit: null, filmedAt: null });
  });

  it("is always read with one export: by its path, or by its job's id", async () => {
    const root = await renders([recordOf({})]);
    const jobs = [jobOf({ id: "wait", state: "queued" })];
    const s = sources(root, jobs, { lineage: async (refs) => new Map(refs.map((r) => [`${r.producer}/${r.shot}`, lineageOf()])) });
    const one = await readExport(s, "teaser/16x9/20261005-121900");
    expect(one?.shots[0]?.lineage?.case).toBe("a-floated");
    expect((await readExport(s, "wait"))?.state).toBe("queued");
    expect(await readExport(s, "teaser/16x9/20200101-000000")).toBeNull();
    expect(await readExport(s, "../../etc")).toBeNull();
  });
});

describe("the footage a scene plays", () => {
  const linked = (over: Partial<LinkedFootage> = {}): LinkedFootage => ({
    ref: "arcade:playtest/open-title",
    producer: "arcade",
    case: { experiment: "playtest", case: "open-title" },
    recipe: "rooftop",
    values: null,
    saved: true,
    media: "clip",
    playing: "playtest/open-title-re",
    newest: null,
    outdated: null,
    elements: [],
    ...over,
  });

  it("lists each scene's cases with the lineage of the film it plays, and says the composition is as rendered when its newest edit is the render's", async () => {
    const root = await renders([recordOf({ commits: { homestudio: "hs1", edit: "e-5", producers: {} } })]);
    const asked: { producer: string; shot: string }[][] = [];
    const s = sources(root, [], {
      lineage: async (refs) => {
        asked.push(refs);
        return new Map(refs.filter((r) => r.shot === "playtest/open-title-re").map((r) => [`${r.producer}/${r.shot}`, lineageOf({ recipe: "rooftop", case: "open-title", parameters: { seconds: 5.8 } })]));
      },
      footage: async (name) => (name === "teaser" ? { head: "e-5", slots: new Map([["s-alpha", [linked()]], ["s-beta", [linked({ ref: "arcade:playtest/gone", case: { experiment: "playtest", case: "gone" }, playing: null, saved: false })]]]) } : null),
    });
    const { exports } = await listExports(s, { lineage: true });
    const [alpha, beta] = exports[0]!.shots as [Required<ExportShot>, Required<ExportShot>];
    expect(exports[0]!.asRendered).toBe(true);
    expect(alpha.footage).toEqual([{ ref: "arcade:playtest/open-title", producer: "arcade", experiment: "playtest", case: "open-title", media: "clip", saved: true, playing: "playtest/open-title-re", outdated: null, lineage: lineageOf({ recipe: "rooftop", case: "open-title", parameters: { seconds: 5.8 } }) }]);
    // A case with no film in the composition's folder or the producer's has no lineage to follow.
    expect(beta.footage[0]).toMatchObject({ case: "gone", playing: null, lineage: null });
    // One ask for the shots and the films the scenes play together.
    expect(asked).toHaveLength(1);
    expect(asked[0]!.map((r) => r.shot).sort()).toEqual(["alpha", "beta", "playtest/open-title-re"]);
  });

  it("is not as rendered once the composition was edited since, and unknown when it is gone or the render has no edit", async () => {
    const root = await renders([
      recordOf({ id: "20261005-000001", commits: { homestudio: null, edit: "e-1", producers: {} } }),
      recordOf({ id: "20261005-000002", composition: "trailer", commits: { homestudio: null, producers: {} } }),
      recordOf({ id: "20261005-000003", composition: "old-cut", commits: { homestudio: null, edit: "e-1", producers: {} } }),
    ]);
    const footage: ExportSources["footage"] = async (name) => (name === "old-cut" ? null : { head: "e-9", slots: new Map() });
    const { exports } = await listExports(sources(root, [], { lineage: async () => new Map(), footage }), { lineage: true });
    expect(Object.fromEntries(exports.map((e) => [e.composition, e.asRendered]))).toEqual({ teaser: false, trailer: null, "old-cut": null });
    // A scene with no footage of its own lists none.
    expect(exports[0]!.shots[0]!.footage).toEqual([]);
  });

  it("is left out of a list that wasn't asked for lineage", async () => {
    const root = await renders([recordOf({})]);
    const footage = vi.fn(async () => ({ head: "e-1", slots: new Map() }));
    const { exports } = await listExports(sources(root, [], { footage, lineage: async () => new Map() }));
    expect(footage).not.toHaveBeenCalled();
    expect(exports[0]).not.toHaveProperty("asRendered");
    expect(exports[0]!.shots[0]).not.toHaveProperty("footage");
  });
});

describe("shotLineages", () => {
  it("follows each shot to its recipe, case and parameters, and says a shot that's gone isn't found", async () => {
    const shots = await realpath(await mkdtemp(path.join(tmpdir(), "homestudio-lineage-")));
    const folder = path.join(shots, "cover-proof", "a-floated");
    await mkdir(folder, { recursive: true });
    await writeFile(path.join(folder, "manifest.json"), JSON.stringify(manifest({ recipe: "rooftop", parameters: { seconds: 6.3, map: "Playground" }, commit: "c9" })));
    await writeFile(path.join(folder, "clip.mp4"), "mp4");
    const producer = { id: "arcade", shotsDir: shots } as ResolvedProducer;
    const lineage = shotLineages((id) => (id === "arcade" ? producer : null), async () => ({ review: {}, experiments: new Map() }));

    const found = await lineage([{ producer: "arcade", shot: "cover-proof/a-floated" }, { producer: "arcade", shot: "deleted" }, { producer: "nobody", shot: "x" }]);
    expect(found.get("arcade/cover-proof/a-floated")).toMatchObject({ found: true, recipe: "rooftop", recipeLabel: "Rooftop", experiment: "cover-proof", parameters: { seconds: 6.3, map: "Playground" }, commit: "c9" });
    expect(found.get("arcade/deleted")).toBeUndefined();
    expect(found.get("nobody/x")).toBeUndefined();
  });
});

describe("what an export is of, and its name (ticket 578)", () => {
  it("reports of and name for a plain render, and for an old cut's render from the cut label it carries", async () => {
    const root = await renders([
      recordOf({ id: "20261005-121900", startedAt: "2026-10-05T12:19:00.000Z" }),
      recordOf({ id: "20261006-090000", composition: "set", cut: "c1", label: "the-bit", startedAt: "2026-10-06T09:00:00.000Z" }),
      recordOf({ id: "20261007-090000", composition: "set", cut: "c2", name: "Kept name", label: "c2-label", startedAt: "2026-10-07T09:00:00.000Z" }),
    ]);
    const { exports } = await listExports(sources(root));
    const by = (id: string) => exports.find((e) => e.render === id)!;
    expect(by("20261005-121900")).toMatchObject({ of: { composition: "teaser" }, name: "The teaser", composition: "teaser", title: "The teaser" });
    expect(by("20261006-090000")).toMatchObject({ of: { composition: "set", cut: "c1" }, name: "the-bit", cut: "c1" });
    expect(by("20261007-090000")).toMatchObject({ of: { composition: "set", cut: "c2" }, name: "Kept name" });
    // A cut's name now, from its cuts.json, names an old render that kept none.
    const named = await listExports(sources(root, [], { cutNames: async () => new Map([["c1", "The bit"]]) }));
    expect(named.exports.find((e) => e.render === "20261006-090000")!.name).toBe("The bit");
  });
});
