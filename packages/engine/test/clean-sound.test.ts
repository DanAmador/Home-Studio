import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify from "fastify";
import { describe, expect, it, vi } from "vitest";
import type { CutRange, RenderRecord, RenderRequest } from "@homestudio/contract/api";
import { registerCuts, type CutsDeps } from "../src/compositions/cuts";
import { listed } from "../src/compositions/ranges";
import { playSounds, writeRangeRoot } from "../src/compositions/render-range";
import type { Ref } from "../src/workflows/nodes";
import { BUILTINS } from "../src/workflows/nodes/builtins";
// The module's logic is plain code with no dependencies, so it is imported as it is.
// @ts-expect-error a .mjs file with no types
import { joinPieces, laughCurve, mixGraph, piecesOf, roomGains, writeEnvelope } from "../../prep-modules/clean-sound-dpdfnet/clean-sound.mjs";

/**
 * Clean sound (510): the prep module's logic (pieces DPDFNet hears and their joins, the room riding the laugh curve, the mix), a cut
 * pointed at its recording's cleaned sound and back, and a range render playing it. The model itself and a whole show are run by
 * hand on a panel show copy (the ticket's report), not here.
 */

const db = (g: number) => 20 * Math.log10(g);
/** The gain at second `t`, gains a hundredth of a second apart. */
const at = (gs: Float32Array, t: number) => gs[Math.round(t * 100)]!;

describe("the module's logic", () => {
  it("cuts the sound into pieces that join end to end, a short last one going with the one before", () => {
    const ps = piecesOf(910, 300, 20) as { start: number; end: number; keep: { from: number; to: number } }[];
    expect(ps.map((p) => [p.start + p.keep.from, p.start + p.keep.to])).toEqual([[0, 300], [300, 600], [600, 910]]);
    expect(ps.map((p) => [p.start, p.end])).toEqual([[0, 320], [280, 620], [580, 910]]);
    expect(piecesOf(1000, 300, 20).length).toBe(4);
    expect(piecesOf(100, 300, 20)).toEqual([{ start: 0, end: 100, keep: { from: 0, to: 100 } }]);
  });

  it("joins the pieces' voices into one as long as the sound, fading across each join", () => {
    const total = 910;
    const pieces = piecesOf(total, 300, 20);
    // The same moment heard twice: piece k hears every sample as k, so a join fades from one value to the next.
    const out: number[] = [];
    joinPieces(pieces, 10, (p: { start: number; end: number }, k: number) => new Float32Array(p.end - p.start).fill(k), (part: Float32Array) => out.push(...part));
    expect(out.length).toBe(total);
    expect(out.slice(0, 295).every((v) => v === 0)).toBe(true);
    expect(out[300 - 5]).toBeGreaterThan(0);
    expect(out[300 + 4]).toBeLessThan(1);
    for (let i = 296; i < 305; i++) expect(out[i]!).toBeGreaterThanOrEqual(out[i - 1]!);
    expect(out.slice(305, 595).every((v) => v === 1)).toBe(true);
    expect(out.slice(605).every((v) => v === 2)).toBe(true);
    // A piece the model gives short reads as silence where it stops, never past the sound's end.
    const short: number[] = [];
    joinPieces(piecesOf(100, 300, 20), 10, () => new Float32Array(95).fill(1), (part: Float32Array) => short.push(...part));
    expect(short.length).toBe(100);
    expect(short.slice(95)).toEqual([0, 0, 0, 0, 0]);
  });

  it("reads the laugh curve as the loudest laugh channel, never applause", () => {
    const head = { frames: 3, hop: 0.5, start: 0.25, labels: ["laughter", "applause", "giggling"] };
    // Channel-major: laughter 0, 255, 0; applause 255, 255, 255; giggling 51, 0, 102.
    const curve = laughCurve(Uint8Array.from([0, 255, 0, 255, 255, 255, 51, 0, 102]), head);
    expect([...curve.values].map((v) => Math.round(v * 100) / 100)).toEqual([0.2, 1, 0.4]);
    expect(curve).toMatchObject({ hop: 0.5, start: 0.25 });
  });

  it("holds the room at its level with no laugh, and rides a full laugh up to +10 dB, easing in and out", () => {
    const quiet = roomGains({ hop: 0.5, start: 0.25, values: new Float32Array(20) }, 10) as Float32Array;
    expect(quiet.length).toBe(1001);
    expect(quiet.every((g) => Math.abs(db(g) + 12) < 1e-4)).toBe(true);
    // A full laugh from 2 s to 6 s.
    const values = new Float32Array(40).map((_, f) => (0.25 + f * 0.5 >= 2 && 0.25 + f * 0.5 < 6 ? 1 : 0));
    const gs = roomGains({ hop: 0.5, start: 0.25, values }, 20) as Float32Array;
    expect(db(at(gs, 0))).toBeCloseTo(-12, 1);
    expect(db(at(gs, 5.9))).toBeGreaterThan(9.5);
    expect(Math.max(...[...gs].map(db))).toBeLessThanOrEqual(10.001);
    // Eased in: two smoothing stages start slow, so its first quarter second rises less than its second.
    const start = [...gs].findIndex((g) => db(g) > -11.9) / 100;
    const rise = (a: number, b: number) => db(at(gs, b)) - db(at(gs, a));
    expect(rise(start, start + 0.25)).toBeLessThan(rise(start + 0.25, start + 0.5));
    // Eased out, slower than in: still well up half a second after the laugh, back near the room's level by 12 s.
    expect(db(at(gs, 6.6))).toBeGreaterThan(0);
    expect(db(at(gs, 12))).toBeLessThan(-11);
    // Its own levels.
    const own = roomGains({ hop: 0.5, start: 0.25, values }, 20, { room: -20, laughs: 4 }) as Float32Array;
    expect(db(at(own, 0))).toBeCloseTo(-20, 1);
    expect(db(at(own, 5.9))).toBeCloseTo(4, 0);
  });

  it("holds each gain for its step as a 48 kHz envelope", () => {
    const parts: Float32Array[] = [];
    writeEnvelope(Float32Array.from([0.5, 1, 2]), 0.01, (p: Float32Array) => parts.push(p), 2);
    const env = parts.flatMap((p) => [...p]);
    expect(parts.length).toBe(2);
    expect(env.length).toBe(1440);
    expect([env[0], env[479], env[480], env[959], env[960], env[1439]]).toEqual([0.5, 0.5, 1, 1, 2, 2]);
  });

  it("mixes with the room multiplied by its envelope, or held at its level when the laughs are off", () => {
    const riding = mixGraph({ room: -12, ride: true });
    expect(riding).toContain("afftdn=nr=8:nf=-45[roomf];[2:a]pan=stereo|c0=c0|c1=c0[env];[roomf][env]amultiply[roomg]");
    expect(riding).toContain("highpass=f=150");
    expect(riding).toContain("sidechaincompress=threshold=0.1:ratio=2");
    expect(riding).not.toMatch(/aecho|extrastereo|haas|asendcmd/);
    const held = mixGraph({ room: -6, ride: false });
    expect(held).not.toContain("[2:a]");
    expect(held).toContain("afftdn=nr=8:nf=-45,volume=0.5012[roomg]");
  });
});

describe("a range's render plays the cleaned sound", () => {
  it("swaps the root's sound tags it names, and nothing else", () => {
    const html = '<audio id="v" src="audio/show.m4a" data-start="0"></audio><audio id="m" src="audio/music.m4a" data-start="0"></audio><video src="audio/show.m4a"></video>';
    const out = playSounds(html, { "audio/show.m4a": "audio/show.clean-1.m4a" });
    expect(out).toBe('<audio id="v" src="audio/show.clean-1.m4a" data-start="0"></audio><audio id="m" src="audio/music.m4a" data-start="0"></audio><video src="audio/show.m4a"></video>');
    expect(playSounds(html, undefined)).toBe(html);
  });

  it("writes the range root playing it, and refuses one whose cleaned file is gone", async () => {
    const folder = await mkdtemp(path.join(tmpdir(), "clean-range-"));
    await writeFile(path.join(folder, "index.html"), '<div data-composition-id="root" data-duration="60"><audio id="v" src="audio/show.m4a" data-start="0" data-duration="60" data-hs-recording="f/show.mp4"></audio></div>');
    await expect(writeRangeRoot(folder, "index.html", { from: 10, to: 20, sounds: { "audio/show.m4a": "audio/show.clean-1.m4a" } })).rejects.toThrow(/isn't there now/);
    await mkdir(path.join(folder, "audio"));
    await writeFile(path.join(folder, "audio", "show.clean-1.m4a"), "x");
    const made = await writeRangeRoot(folder, "index.html", { from: 10, to: 20, sounds: { "audio/show.m4a": "audio/show.clean-1.m4a" } });
    const root = await readFile(path.join(folder, made.entry), "utf8");
    expect(root).toContain('src="audio/show.clean-1.m4a"');
    expect(root).toContain('data-media-start="10"');
  });
});

describe("clean_sound on a cut", () => {
  async function fixture(opts: { sound?: boolean } = {}) {
    const folder = await mkdtemp(path.join(tmpdir(), "clean-cut-"));
    await mkdir(path.join(folder, "audio"));
    const ranges: CutRange[] = [
      { id: "c1", name: "The bit", from: 10, to: 20, state: "proposed", madeBy: { by: "person", at: "2026-11-08T00:00:00.000Z" } },
      { id: "c2", name: "After", from: 40, to: 50, state: "proposed", madeBy: { by: "person", at: "2026-11-08T00:00:00.000Z" } },
    ];
    const clip = { track: 1, mediaStart: 0, volume: 1, fadeIn: 0, fadeOut: 0, ducked: false };
    const detail = {
      seconds: 60,
      formats: [{ id: "9x16" }],
      audio: {
        tracks: [],
        clips: [
          { ...clip, id: "v", wordsOf: "v", file: "show.m4a", src: "audio/show.m4a", start: 0, duration: 30, recording: "f/show.mp4" },
          { ...clip, id: "m", wordsOf: "m", file: "music.m4a", src: "audio/music.m4a", start: 0, duration: 60, recording: null },
        ],
        files: [{ file: "show.m4a", src: "audio/show.m4a", seconds: 30 }],
      },
    };
    const labels: string[] = [];
    const compositions = {
      read: async () => detail,
      ranges: async () => ranges,
      folder: () => folder,
      changeRanges: async (_name: string, label: string | (() => string), change: (r: CutRange[]) => unknown) => {
        await change(ranges);
        labels.push(typeof label === "string" ? label : label());
      },
    };
    const sound = {
      cleanSound: vi.fn(async () => ({ file: "/library/.meta/show.mp4.clean-sound.m4a", sha256: "abc" })),
      cutSound: vi.fn(async (_file: string, into: string) => writeFile(into, "cleaned")),
      read: async () => ({ seconds: 30 }),
    };
    const rendered: RenderRequest[] = [];
    const deps = {
      compositions,
      store: { readJson: async () => null },
      rendersRoot: path.join(folder, "renders"),
      bits: {},
      ...(opts.sound === false ? {} : { sound }),
      render: async (request: RenderRequest) => {
        rendered.push(request);
        return [];
      },
    } as unknown as CutsDeps;
    const app = Fastify();
    registerCuts(app, deps);
    const post = (id: string, payload: unknown = {}) => app.inject({ method: "POST", url: `/api/compositions/src/cuts/ranges/${id}/sound`, payload: payload as never });
    return { folder, ranges, labels, sound, rendered, app, post };
  }

  it("cuts the recording's cleaned sound to the voice file once, points the cut at it as one change, and back", async () => {
    const f = await fixture();
    const res = await f.post("c1", { laughs: 8 });
    expect(res.statusCode, res.body).toBe(200);
    expect(f.sound.cleanSound).toHaveBeenCalledWith("f/show.mp4", { laughs: 8 });
    expect(f.sound.cutSound).toHaveBeenCalledTimes(1);
    expect(f.sound.cutSound.mock.calls[0]!.slice(2)).toEqual([0, 30]);
    const played = f.ranges[0]!.sounds!["audio/show.m4a"]!;
    expect(played).toMatch(/^audio\/show\.clean-[0-9a-f]{10}\.m4a$/);
    expect(Object.keys(f.ranges[0]!.sounds!)).toEqual(["audio/show.m4a"]);
    expect(existsSync(path.join(f.folder, played))).toBe(true);
    expect(f.labels).toEqual(['cut "The bit" plays the cleaned sound']);

    // A second time finds the file there.
    expect((await f.post("c1")).statusCode).toBe(200);
    expect(f.sound.cutSound).toHaveBeenCalledTimes(1);

    // Its render plays it.
    expect((await f.app.inject({ method: "POST", url: "/api/compositions/src/cuts/ranges/c1/render", payload: {} })).statusCode).toBe(202);
    expect(f.rendered[0]!.range).toMatchObject({ from: 10, to: 20, sounds: { "audio/show.m4a": played } });

    expect((await f.post("c1", { clean: false })).statusCode).toBe(200);
    expect(f.ranges[0]!.sounds).toBeUndefined();
    expect(f.labels.at(-1)).toBe('cut "The bit" plays the sound as recorded');
  });

  it("refuses a cut with no voice of a recording, and an engine with nothing to clean with", async () => {
    const f = await fixture();
    expect((await f.post("c2")).statusCode).toBe(409);
    expect(f.ranges[1]!.sounds).toBeUndefined();
    expect((await (await fixture({ sound: false })).post("c1")).statusCode).toBe(409);
    expect((await f.post("c1", { laughs: 40 })).statusCode).toBe(400);
  });
});

describe("a cut's renders", () => {
  it("are out of date once it plays other sound, and current again with the sound they played", () => {
    const range: CutRange = { id: "c1", name: "Bit", from: 10, to: 20, state: "proposed", madeBy: { by: "person", at: "2026-11-08T00:00:00.000Z" } };
    const raw = { id: "raw", cut: "c1", range: { from: 10, to: 20 } } as unknown as RenderRecord;
    const clean = { id: "clean", cut: "c1", range: { from: 10, to: 20, sounds: { "audio/a.m4a": "audio/a.clean-1.m4a" } } } as unknown as RenderRecord;
    const stale = (r: CutRange) => Object.fromEntries(listed([r], 60, [raw, clean], [])[0]!.renders.map((x) => [x.render, x.stale ?? false]));
    expect(stale(range)).toEqual({ raw: false, clean: true });
    expect(stale({ ...range, sounds: { "audio/a.m4a": "audio/a.clean-1.m4a" } })).toEqual({ raw: true, clean: false });
  });
});

describe("the Clean sound step", () => {
  const node = BUILTINS.find((n) => n.id === "clean-sound")!;
  const cut: Ref = { kind: "cut", id: "c1", data: { source: "src" } };

  it("points a cut at the cleaned sound with its params, and passes a composition through", () => {
    expect(node).toMatchObject({ lane: "instant", tool: "clean_sound", family: "shape" });
    expect(node.args({ cut }, { laughs: "off", room: -10 }, { run: "r", item: "i", workflow: "w" })).toEqual({ name: "src", id: "c1", laughs: "off", room: -10, run: "r", item: "i", node: "clean-sound@1.0.0" });
    expect(node.args({ cut }, { clean: false }, undefined)).toEqual({ name: "src", id: "c1", clean: false });
    expect(node.args({ composition: { kind: "composition", id: "x" } }, {}, undefined)).toBeNull();
    expect(node.outputs(undefined, { cut }, async () => null)).toEqual({ cut });
  });
});
