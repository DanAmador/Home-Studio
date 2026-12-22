import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify from "fastify";
import { describe, expect, it, vi } from "vitest";
import type { CutRange, RenderRecord, RenderRequest } from "@homestudio/contract/api";
import { registerCuts, type CutsDeps } from "../src/compositions/cuts";
import { listed } from "../src/compositions/ranges";
import { playPictures, writeRangeRoot } from "../src/compositions/render-range";
import type { Ref } from "../src/workflows/nodes";
import { BUILTINS } from "../src/workflows/nodes/builtins";

/**
 * Better picture (511): a cut pointed at its recording's cleaned picture and back, and a range render playing it. The module
 * (ffmpeg's hqdn3d and the night-lift LUT into HEVC) and a whole show are run by hand on a panel show copy (the ticket's report), not here.
 */

const CLEAN = "refs/library/f/.meta/show.mp4.clean-picture.mp4";

describe("a range's render plays the cleaned picture", () => {
  it("swaps the footage of the recordings it names, and nothing else", () => {
    const html = '<video id="a" src="refs/library/f/show.mp4" data-start="0" muted></video><video id="b" src="refs/library/f/other.mp4"></video><audio src="refs/library/f/show.mp4"></audio>';
    expect(playPictures(html, { "f/show.mp4": CLEAN })).toBe(html.replace('src="refs/library/f/show.mp4" data-start', `src="${CLEAN}" data-start`));
    expect(playPictures(html, undefined)).toBe(html);
  });

  it("writes the scene playing it into the range's copy, wound or not", async () => {
    const folder = await mkdtemp(path.join(tmpdir(), "picture-range-"));
    await mkdir(path.join(folder, "compositions"));
    const scene = '<template id="s"><div data-composition-id="s" data-start="0" data-duration="600"><video id="s-footage" src="refs/library/f/show.mp4" data-start="0" data-media-start="0" muted></video></div></template>';
    await writeFile(path.join(folder, "compositions", "s.html"), scene);
    await writeFile(path.join(folder, "index.html"), '<div data-composition-id="root" data-duration="600"><div id="s" data-composition-id="s" data-composition-src="compositions/s.html" data-start="0" data-duration="600"></div></div>');
    for (const from of [5, 300]) {
      const made = await writeRangeRoot(folder, "index.html", { from, to: from + 10, pictures: { "f/show.mp4": CLEAN } });
      const copy = made.files.find((f) => f.endsWith("s.html"))!;
      const text = await readFile(path.join(folder, copy), "utf8");
      expect(text).toContain(`src="${CLEAN}"`);
      expect(await readFile(path.join(folder, made.entry), "utf8")).toContain(`data-composition-src="${copy}"`);
    }
    // Without pictures the scene isn't copied for that.
    expect((await writeRangeRoot(folder, "index.html", { from: 5, to: 15 })).files).toEqual(["index.range.html"]);
  });
});

describe("better_picture on a cut", () => {
  async function fixture(opts: { picture?: boolean; there?: boolean } = {}) {
    const ranges: CutRange[] = [
      { id: "c1", name: "The bit", from: 10, to: 20, state: "proposed", madeBy: { by: "person", at: "2026-11-08T00:00:00.000Z" } },
      { id: "c2", name: "After", from: 40, to: 50, state: "proposed", madeBy: { by: "person", at: "2026-11-08T00:00:00.000Z" } },
    ];
    const detail = {
      seconds: 60,
      formats: [{ id: "9x16" }],
      shotsInOrder: [
        { slot: "show", recording: "f/show.mp4", start: 0, seconds: 30 },
        { slot: "card", start: 30, seconds: 30 },
      ],
      audio: { tracks: [], clips: [], files: [] },
    };
    const labels: string[] = [];
    const compositions = {
      read: async () => detail,
      ranges: async () => ranges,
      resolveRef: async (ref: string) => (opts.there === false ? null : `/store/${ref}`),
      changeRanges: async (_name: string, label: string | (() => string), change: (r: CutRange[]) => unknown) => {
        await change(ranges);
        labels.push(typeof label === "string" ? label : label());
      },
    };
    const picture = { cleanPicture: vi.fn(async () => ({ file: "/store/library/f/.meta/show.mp4.clean-picture.mp4", sha256: "abc" })) };
    const rendered: RenderRequest[] = [];
    const deps = {
      compositions,
      store: { readJson: async () => null },
      rendersRoot: "/nowhere/renders",
      bits: {},
      ...(opts.picture === false ? {} : { picture }),
      render: async (request: RenderRequest) => {
        rendered.push(request);
        return [];
      },
    } as unknown as CutsDeps;
    const app = Fastify();
    registerCuts(app, deps);
    const post = (id: string, payload: unknown = {}) => app.inject({ method: "POST", url: `/api/compositions/src/cuts/ranges/${id}/picture`, payload: payload as never });
    const render = () => app.inject({ method: "POST", url: "/api/compositions/src/cuts/ranges/c1/render", payload: {} });
    return { ranges, labels, picture, rendered, post, render };
  }

  it("points the cut at the recording's cleaned picture as one change, its render plays it, and back", async () => {
    const f = await fixture();
    const res = await f.post("c1");
    expect(res.statusCode, res.body).toBe(200);
    expect(f.picture.cleanPicture).toHaveBeenCalledWith("f/show.mp4", {});
    expect(f.ranges[0]!.pictures).toEqual({ "f/show.mp4": CLEAN });
    expect(f.labels).toEqual(['cut "The bit" plays the better picture']);

    expect((await f.render()).statusCode).toBe(202);
    expect(f.rendered[0]!.range).toEqual({ from: 10, to: 20, pictures: { "f/show.mp4": CLEAN } });

    // No lift: the prep's step is asked without its grade.
    expect((await f.post("c1", { grade: false })).statusCode).toBe(200);
    expect(f.picture.cleanPicture).toHaveBeenLastCalledWith("f/show.mp4", { grade: false });

    expect((await f.post("c1", { better: false })).statusCode).toBe(200);
    expect(f.ranges[0]!.pictures).toBeUndefined();
    expect(f.labels.at(-1)).toBe('cut "The bit" plays the picture as recorded');
  });

  it("refuses a cut with no footage of a recording, an engine with nothing to clean with, a gone picture and a grade that isn't yes or no", async () => {
    const f = await fixture();
    expect((await f.post("c2")).statusCode).toBe(409);
    expect(f.ranges[1]!.pictures).toBeUndefined();
    expect((await (await fixture({ picture: false })).post("c1")).statusCode).toBe(409);
    expect((await f.post("c1", { grade: "yes" })).statusCode).toBe(400);
    const gone = await fixture({ there: false });
    expect((await gone.post("c1")).statusCode).toBe(200);
    const res = await gone.render();
    expect(res.statusCode).toBe(409);
    expect(res.body).toMatch(/run Better picture on the cut again/);
    expect(gone.rendered).toEqual([]);
  });
});

describe("a cut's renders", () => {
  it("are out of date once it plays another picture", () => {
    const range: CutRange = { id: "c1", name: "Bit", from: 10, to: 20, state: "proposed", madeBy: { by: "person", at: "2026-11-08T00:00:00.000Z" } };
    const raw = { id: "raw", cut: "c1", range: { from: 10, to: 20 } } as unknown as RenderRecord;
    const better = { id: "better", cut: "c1", range: { from: 10, to: 20, pictures: { "f/show.mp4": CLEAN } } } as unknown as RenderRecord;
    const stale = (r: CutRange) => Object.fromEntries(listed([r], 60, [raw, better], [])[0]!.renders.map((x) => [x.render, x.stale ?? false]));
    expect(stale(range)).toEqual({ raw: false, better: true });
    expect(stale({ ...range, pictures: { "f/show.mp4": CLEAN } })).toEqual({ raw: true, better: false });
    expect(stale({ ...range, pictures: { "f/show.mp4": "refs/library/f/.meta/other.mp4" } })).toEqual({ raw: true, better: true });
  });
});

describe("the Better picture step", () => {
  const node = BUILTINS.find((n) => n.id === "better-picture")!;
  const cut: Ref = { kind: "cut", id: "c1", data: { source: "src" } };

  it("points a cut at the better picture with its params, and passes a composition through", () => {
    expect(node).toMatchObject({ lane: "instant", tool: "better_picture", family: "shape" });
    expect(node.args({ cut }, { grade: false }, { run: "r", item: "i", workflow: "w" })).toEqual({ name: "src", id: "c1", grade: false, run: "r", item: "i", node: "better-picture@1.0.0" });
    expect(node.args({ cut }, { better: false }, undefined)).toEqual({ name: "src", id: "c1", better: false });
    expect(node.args({ composition: { kind: "composition", id: "x" } }, {}, undefined)).toBeNull();
    expect(node.outputs(undefined, { cut }, async () => null)).toEqual({ cut });
  });
});
