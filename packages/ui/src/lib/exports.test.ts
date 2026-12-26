import { describe, expect, it } from "vitest";
import type { CompositionSummary, Export, FilmJob } from "@homestudio/contract/api";
import { leftovers, formatWords, languageOf, splitFormat, clock, compositionsOf, cutNameOf, exportName, filmGroup, filmPercent, filmProducersOf, filmSeconds, filterExports, filterFilms, filtersOf, formatsOf, factsOf, slidesOf, videosOf, paramsOf, projectsOf, RECORDINGS, renderProducersOf, rowClass, shapeOf, siblingsOf, zipHref } from "./exports";

const one = (over: Partial<Export> = {}): Export => ({
  id: "teaser/16x9/20261005-121900",
  of: { composition: "teaser" },
  name: "The teaser",
  composition: "teaser",
  title: "The teaser",
  format: "16x9",
  render: "20261005-121900",
  label: null,
  state: "done",
  quality: "looks",
  range: null,
  batch: null,
  run: null,
  width: 1920,
  height: 1080,
  seconds: 8,
  bytes: 1000,
  file: "/api/renders/teaser/16x9/20261005-121900/render.mp4",
  progress: null,
  error: null,
  job: null,
  requestedBy: null,
  enqueuedAt: null,
  startedAt: "2026-10-05T12:19:00.000Z",
  endedAt: null,
  renderSeconds: 10,
  hyperframes: "0.8.82",
  commits: { homestudio: null, producers: {} },
  shots: [],
  ships: false,
  ...over,
});

/** A composition in the store, as much of one as the filters read. */
const made = (name: string, producers: string[], project: string | null = null): CompositionSummary => ({ name, title: name, about: "", width: 1920, height: 1080, seconds: 8, shots: 1, producers, project, updatedAt: "2026-10-05T12:00:00.000Z", role: "film" });

describe("filters", () => {
  it("are read off the hash's query and written back without what is left at all", () => {
    const filters = filtersOf(new URLSearchParams("composition=teaser&format=9x16&state=problems"));
    expect(filters).toEqual({ composition: "teaser", format: "9x16", producer: null, project: null, state: "problems" });
    expect(paramsOf(filters).toString()).toBe("composition=teaser&format=9x16&state=problems");
    expect(filtersOf(new URLSearchParams("project=Acme+tutorials")).project).toBe("Acme tutorials");
    expect(paramsOf({ composition: null, format: null, producer: null, project: "Acme tutorials", state: "all" }).toString()).toBe("project=Acme+tutorials");
    expect(paramsOf({ composition: null, format: null, producer: null, project: null, state: "all" }).toString()).toBe("");
    // A state it doesn't know is all of them.
    expect(filtersOf(new URLSearchParams("state=sleeping")).state).toBe("all");
  });

  it("keep the exports they name: by composition, by format, by what state it is in", () => {
    const list = [
      one({ id: "a", composition: "teaser", format: "16x9", state: "done" }),
      one({ id: "b", composition: "teaser", format: "9x16", state: "rendering" }),
      one({ id: "c", composition: "trailer", format: "16x9", state: "failed" }),
      one({ id: "d", composition: "trailer", format: "16x9", state: "queued" }),
    ];
    const ids = (f: Partial<Parameters<typeof filterExports>[1]>) => filterExports(list, { composition: null, format: null, producer: null, project: null, state: "all", ...f }).map((e) => e.id);
    expect(ids({})).toEqual(["a", "b", "c", "d"]);
    expect(ids({ composition: "trailer" })).toEqual(["c", "d"]);
    expect(ids({ format: "9x16" })).toEqual(["b"]);
    expect(ids({ state: "live" })).toEqual(["b", "d"]);
    expect(ids({ state: "done" })).toEqual(["a"]);
    expect(ids({ state: "problems" })).toEqual(["c"]);
  });

  it("keep the renders of a source's cuts (a Cuts board's Exports link), read off the compositions they are of", () => {
    const list = [one({ id: "a", composition: "set-cut-1" }), one({ id: "b", composition: "set-cut-2" }), one({ id: "c", composition: "teaser" })];
    const cut = (name: string) => ({ name, title: name, about: "", width: 1080, height: 1920, seconds: 30, shots: 1, producers: [], project: null, updatedAt: "", role: "copy" as const, cut: { source: { source: "mic/set.wav", kind: "recording" as const, from: 0, to: 30 }, unit: null } });
    const madeBy = factsOf([cut("set-cut-1"), cut("set-cut-2"), { ...cut("teaser"), cut: undefined }, made("panel-show", [])]);
    const filters = filtersOf(new URLSearchParams("source=mic%2Fset.wav"));
    expect(filters.source).toBe("mic/set.wav");
    expect(paramsOf(filters).get("source")).toBe("mic/set.wav");
    expect(filterExports(list, filters, madeBy).map((e) => e.id)).toEqual(["a", "b"]);
    // A stretch's export belongs to the show itself, with `cut` naming the stretch; a full-show export without `cut` is left off.
    const showExports = [one({ id: "r1-exp", composition: "panel-show", cut: "r1" }), one({ id: "whole", composition: "panel-show", cut: null }), one({ id: "other", composition: "teaser", cut: "r2" })];
    expect(filterExports(showExports, filtersOf(new URLSearchParams("source=panel-show")), madeBy).map((e) => e.id)).toEqual(["r1-exp"]);
  });

  it("keep the renders of a producer, read off the compositions they are of", () => {
    const list = [
      one({ id: "a", composition: "teaser" }),
      one({ id: "b", composition: "trailer" }),
      // Rendered from a composition that isn't in the store any more.
      one({ id: "c", composition: "gone" }),
    ];
    const madeBy = factsOf([made("teaser", ["arcade"]), made("trailer", ["arcade", "scenes"])]);
    const ids = (producer: string | null, map = madeBy) =>
      filterExports(list, { composition: null, format: null, producer, project: null, state: "all" }, map).map((e) => e.id);
    expect(ids("arcade")).toEqual(["a", "b"]);
    expect(ids("scenes")).toEqual(["b"]);
    // A composition the store has lost is made from no one.
    expect(ids("nobody")).toEqual([]);
    expect(ids(null)).toEqual(["a", "b", "c"]);
    // The compositions haven't been read yet: the filter waits rather than emptying the list.
    expect(ids("arcade", new Map())).toEqual(["a", "b", "c"]);
  });

  it("keep the renders of compositions cut from recordings, which name no producer", () => {
    const list = [one({ id: "a", composition: "teaser" }), one({ id: "b", composition: "set-short" }), one({ id: "c", composition: "gone" })];
    const madeBy = factsOf([made("teaser", ["arcade"]), made("set-short", [])]);
    const ids = (producer: string | null) =>
      filterExports(list, { composition: null, format: null, producer, project: null, state: "all" }, madeBy).map((e) => e.id);
    // A composition the store has lost is no one's, the recordings' included.
    expect(ids(RECORDINGS)).toEqual(["b"]);
    expect(renderProducersOf(list, madeBy)).toEqual(["arcade", RECORDINGS]);
    expect(renderProducersOf(list.slice(0, 1), madeBy)).toEqual(["arcade"]);
    expect(compositionsOf(list, { producer: RECORDINGS, project: null }, madeBy).map((c) => c.name)).toEqual(["set-short"]);
  });

  it("offer the producers the renders are made from, and narrow the compositions to the one picked", () => {
    const list = [one({ id: "a", composition: "teaser" }), one({ id: "b", composition: "trailer", title: null })];
    const madeBy = factsOf([made("teaser", ["arcade"]), made("trailer", ["arcade", "scenes"])]);
    expect(renderProducersOf(list, madeBy)).toEqual(["arcade", "scenes"]);
    expect(renderProducersOf(list, new Map())).toEqual([]);
    expect(compositionsOf(list, { producer: "scenes", project: null }, madeBy)).toEqual([{ name: "trailer", title: "trailer", producers: ["arcade", "scenes"], renders: 1 }]);
    expect(compositionsOf(list, { producer: null, project: null }, madeBy).map((c) => c.name)).toEqual(["teaser", "trailer"]);
    // No knowledge yet: every composition stays rather than the list going empty.
    expect(compositionsOf(list, { producer: "scenes", project: null }, new Map()).map((c) => c.name)).toEqual(["teaser", "trailer"]);
  });

  it("keep the renders of a project, and offer the projects the compositions name", () => {
    const list = [one({ id: "a", composition: "ep1" }), one({ id: "b", composition: "ep2" }), one({ id: "c", composition: "loose" })];
    const facts = factsOf([made("ep1", ["acme"], "Acme tutorials"), made("ep2", ["acme"], "Acme tutorials"), made("loose", ["arcade"])]);
    const ids = (project: string | null, map = facts) =>
      filterExports(list, { composition: null, format: null, producer: null, project, state: "all" }, map).map((e) => e.id);
    // Several compositions share one project: that is what it is for.
    expect(ids("Acme tutorials")).toEqual(["a", "b"]);
    // One that names no project belongs to none, so a picked project drops it.
    expect(ids(null)).toEqual(["a", "b", "c"]);
    expect(ids("Nothing")).toEqual([]);
    // No knowledge yet: the filter waits rather than emptying the list.
    expect(ids("Acme tutorials", new Map())).toEqual(["a", "b", "c"]);
    // A composition that says none isn't offered as one.
    expect(projectsOf(list, facts)).toEqual(["Acme tutorials"]);
    expect(projectsOf(list, new Map())).toEqual([]);
    // And the composition filter narrows to the project picked.
    expect(compositionsOf(list, { producer: null, project: "Acme tutorials" }, facts).map((c) => c.name)).toEqual(["ep1", "ep2"]);
  });

  it("read the composition filter by title, not by the slug under it, and say whose each is", () => {
    const list = [
      one({ id: "a", composition: "zebra", title: "A first cut" }),
      one({ id: "b", composition: "apple", title: "Zebra crossing" }),
      one({ id: "c", composition: "apple", title: "Zebra crossing" }),
    ];
    const madeBy = factsOf([made("zebra", ["arcade"]), made("apple", ["acme"])]);
    expect(compositionsOf(list, { producer: null, project: null }, madeBy)).toEqual([
      { name: "zebra", title: "A first cut", producers: ["arcade"], renders: 1 },
      { name: "apple", title: "Zebra crossing", producers: ["acme"], renders: 2 },
    ]);
  });
});

describe("one video a row", () => {
  const at = (id: string, hour: number, over: Partial<Export> = {}) => one({ id, composition: "teaser", format: "16x9", startedAt: `2026-10-05T${String(hour).padStart(2, "0")}:00:00.000Z`, ...over });

  it("shows a video once, by its newest finished export, the videos newest first", () => {
    const { videos } = videosOf([at("old", 9), at("new", 11), at("tall", 10, { format: "9x16" }), at("cut", 12, { cut: "r1" })]);
    expect(videos.map((v) => [v.latest.id, v.exports])).toEqual([["cut", 1], ["new", 2], ["tall", 1]]);
  });

  it("puts running ones apart, and a failed or cancelled one only while nothing newer finished or runs", () => {
    const failedAfter = videosOf([at("done", 9), at("bad", 10, { state: "failed" })]);
    expect([failedAfter.videos.map((v) => v.latest.id), failedAfter.failed.map((e) => e.id)]).toEqual([["done"], ["bad"]]);
    expect(videosOf([at("bad", 9, { state: "failed" }), at("done", 10)]).failed).toEqual([]);
    const retried = videosOf([at("bad", 9, { state: "failed" }), at("going", 10, { state: "rendering" })]);
    expect([retried.live.map((e) => e.id), retried.failed, retried.videos]).toEqual([["going"], [], []]);
    expect(videosOf([at("stopped", 9, { state: "cancelled" })]).cancelled.map((e) => e.id)).toEqual(["stopped"]);
  });
});

describe("words", () => {
  it("name a render by its label, else the stretch it shows, else the whole cut", () => {
    expect(exportName({ label: "final", range: null })).toBe("final");
    expect(exportName({ label: null, range: { from: 42, to: 70.5 } })).toBe("0:42.0 – 1:10.5");
    expect(exportName({ label: null, range: null })).toBe("Whole video");
    expect(clock(67.44)).toBe("1:07.4");
  });

  it("say a shape from its picture, or from its format while it has none", () => {
    expect(shapeOf({ format: "9x16", width: 1080, height: 1920 })).toBe("9:16 · 1080p");
    expect(shapeOf({ format: "16x9", width: 1280, height: 720 })).toBe("16:9 · 720p");
    expect(shapeOf({ format: "9x16", width: null, height: null })).toBe("9:16");
    expect(shapeOf({ format: null, width: null, height: null })).toBe("—");
  });

  it("find the other formats of one request, and the compositions and formats a list holds", () => {
    const list = [
      one({ id: "a", batch: "b1", format: "16x9" }),
      one({ id: "b", batch: "b1", format: "9x16" }),
      one({ id: "c", batch: "b2", composition: "trailer", title: null, format: "16x9" }),
    ];
    expect(siblingsOf(list, list[0]!).map((e) => e.id)).toEqual(["b"]);
    expect(siblingsOf(list, one({ id: "x", batch: null }))).toEqual([]);
    expect(compositionsOf(list)).toEqual([
      { name: "teaser", title: "The teaser", producers: [], renders: 2 },
      { name: "trailer", title: "trailer", producers: [], renders: 1 },
    ]);
    expect(formatsOf(list)).toEqual(["16x9", "9x16"]);
  });

  it("mark the picked row with a bar as well as a tint, so a hovered neighbour can't pass for it", () => {
    expect(rowClass(true)).toContain("border-l-primary");
    expect(rowClass(true)).toContain("bg-primary/15");
    expect(rowClass(false)).toContain("border-l-transparent");
    expect(rowClass(false)).not.toContain("bg-primary");
  });
});

describe("films", () => {
  const film = (over: Partial<FilmJob> = {}): FilmJob =>
    ({ kind: "film", lane: "films", id: "f1", producer: "arcade", recipe: "rooftop", parameters: {}, shot: "cover", state: "done", attempts: 0, refusals: [], progress: null, outcome: null, problems: [], parent: null, requestedBy: "ui", worker: "arcade/live-editor", commits: { producer: null, homestudio: null }, filmStarted: true, cancelling: false, handle: null, enqueuedAt: "2026-10-05T12:00:00.000Z", startedAt: "2026-10-05T12:00:10.000Z", endedAt: "2026-10-05T12:00:40.500Z", ...over }) as FilmJob;

  it("are grouped by what is left of them: still to end, landed, or ended without a shot", () => {
    expect(["queued", "checking", "filming"].map((state) => filmGroup({ state } as FilmJob))).toEqual(["live", "live", "live"]);
    expect(filmGroup({ state: "done" })).toBe("done");
    expect(["failed", "refused", "cancelled"].map((state) => filmGroup({ state } as FilmJob))).toEqual(["problems", "problems", "problems"]);
  });

  it("are kept by producer and by group, and the producers are listed", () => {
    const jobs = [film({ id: "a", state: "filming" }), film({ id: "b", producer: "graph", state: "failed" }), film({ id: "c", state: "done" })];
    expect(filterFilms(jobs, { producer: null, state: "all" }).map((j) => j.id)).toEqual(["a", "b", "c"]);
    expect(filterFilms(jobs, { producer: "arcade", state: "all" }).map((j) => j.id)).toEqual(["a", "c"]);
    expect(filterFilms(jobs, { producer: null, state: "problems" }).map((j) => j.id)).toEqual(["b"]);
    expect(filmProducersOf(jobs)).toEqual(["arcade", "graph"]);
  });

  it("say how far along they are and how long they took", () => {
    expect(filmPercent({ progress: { phase: "filming", frames: { done: 30, total: 120 } } })).toBe(25);
    expect(filmPercent({ progress: { phase: "starting", frames: null } })).toBeNull();
    expect(filmPercent({ progress: null })).toBeNull();
    expect(filmSeconds(film())).toBe(30.5);
    expect(filmSeconds(film({ endedAt: null }))).toBeNull();
  });
});

describe("a stills render", () => {
  it("has slides, and an mp4 has none", () => {
    expect(slidesOf(one({ id: "a", file: null, files: ["/s/1.jpg", "/s/2.jpg"] }))).toHaveLength(2);
    expect(slidesOf(one({ id: "b" }))).toEqual([]);
  });
});

describe("cutNameOf", () => {
  it("names a range export by its cut's range name, falling back to its slugged label with dashes as spaces", () => {
    const names = new Map([["r1", "Answer · Guilt over a pay pig's $1,000 gift"], ["panel-show:r2", "Juni · The dentist"]]);
    expect(cutNameOf({ cut: null, label: "final" }, names)).toBeNull();
    expect(cutNameOf({ cut: "r1", label: "answer-guilt-over-a-pay-pig-s" }, names)).toBe("Answer · Guilt over a pay pig's $1,000 gift");
    expect(cutNameOf({ composition: "panel-show", cut: "r2", label: "juni-the-dentist" }, names)).toBe("Juni · The dentist");
    expect(cutNameOf({ cut: "r9", label: "answer-guilt-over-a-pay-pig-s" }, names)).toBe("answer guilt over a pay pig s");
    expect(cutNameOf({ cut: "r9", label: null }, names)).toBeNull();
  });
});

describe("the run filter", () => {
  const list = [
    one({ id: "a", run: "run-1", composition: "teaser", format: "9x16" }),
    one({ id: "b", run: "run-1", composition: "trailer", format: "9x16", state: "rendering", file: null }),
    one({ id: "c", run: "run-2", composition: "teaser" }),
    one({ id: "d", run: null, composition: "teaser" }),
  ];
  const base = { composition: null, format: null, producer: null, project: null, state: "all" as const };
  it("is read off `?run=` and written back, and keeps that run's exports alone", () => {
    const filters = filtersOf(new URLSearchParams("run=run-1&composition=teaser"));
    expect(filters.run).toBe("run-1");
    expect(paramsOf(filters).toString()).toBe("composition=teaser&run=run-1");
    expect(filtersOf(new URLSearchParams("")).run).toBeUndefined();
    expect(filterExports(list, { ...base, run: "run-1" }).map((e) => e.id)).toEqual(["a", "b"]);
    expect(filterExports(list, { ...base, run: "run-1", composition: "teaser" }).map((e) => e.id)).toEqual(["a"]);
    expect(filterExports(list, { ...base, run: "run-3" })).toEqual([]);
    expect(filterExports(list, { ...base, run: null }).map((e) => e.id)).toEqual(["a", "b", "c", "d"]);
  });

  it("sends the zip the engine's own filters when it can, and the shown ids when only the page can tell", () => {
    expect(zipHref(list, { ...base, run: "run-1" })).toBe("/api/exports/zip?run=run-1");
    expect(zipHref(list, { ...base, run: "run-1", composition: "teaser", format: "9x16" })).toBe("/api/exports/zip?run=run-1&composition=teaser&format=9x16");
    expect(zipHref(list, base)).toBe("/api/exports/zip");
    // A producer, project or source is the page's: the finished shown renders go by id.
    expect(zipHref(list, { ...base, project: "Gig" })).toBe("/api/exports/zip?id=a&id=c&id=d");
    // Nothing finished on show: nothing to download (a render still running has no file).
    expect(zipHref([list[1]!], { ...base, run: "run-1" })).toBeNull();
    expect(zipHref([], base)).toBeNull();
  });
});

describe("a render's language (ADR 0008)", () => {
  it("splits the format key and names the language", () => {
    expect(splitFormat("16x9")).toEqual({ format: "16x9", language: null });
    expect(splitFormat("16x9.es")).toEqual({ format: "16x9", language: "es" });
    expect(languageOf({ format: "9x16.pt-BR" })).toBe("pt-BR");
    expect(languageOf({ format: null })).toBeNull();
    expect(formatWords("16x9")).toBe("16:9");
    expect(formatWords("16x9.es")).toBe("16:9 · Spanish");
  });
});

describe("leftovers", () => {
  const names = new Set(["teaser", "clips"]);
  const cut = (id: string, over: Partial<Export> = {}) => one({ composition: "clips", cut: id, id: `clips/9x16/${id}`, render: id, ...over });
  const cuts = new Map([["clips", new Map([["kept", "approved"], ["nope", "rejected"]])]]);
  it("lists done exports whose composition is gone, or whose cut was removed or rejected", () => {
    const list = [one(), one({ composition: "gone", id: "gone/16x9/a", render: "a" }), cut("kept"), cut("nope"), cut("removed")];
    expect(leftovers(list, names, cuts).map((e) => e.id)).toEqual(["gone/16x9/a", "clips/9x16/nope", "clips/9x16/removed"]);
  });
  it("leaves alone what is not done, and a source whose cuts are not read", () => {
    expect(leftovers([cut("nope", { state: "failed" }), cut("x")], names, new Map())).toEqual([]);
  });
});
