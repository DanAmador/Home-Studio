import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir, userInfo } from "node:os";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { CompositionDetail, FramingScene } from "@homestudio/contract/api";
import { placedLeaves } from "@homestudio/contract/scenes";
import { hyperframesLint } from "../src/compositions/check";
import { resolveConfig } from "../src/config";
import { linkRefs } from "../src/refs";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeStore } from "./fixtures";

/**
 * A grouped composition plays as the same scenes flat do (scenes made of scenes): the same leaves at the
 * same times, its holder's file copied for another format with the leaves' copies under it, the framing
 * listing the leaves, and with the HyperFrames CLI (`HOMESTUDIO_CLI_TESTS=1`) the same pictures and a
 * lint with no error. Needs ffmpeg.
 */
const asked = process.env.HOMESTUDIO_CLI_TESTS === "1";
// The suite gives each file a home of its own; the CLI's package cache and its browser live in the real one.
if (asked) process.env.HOME = userInfo().homedir;

let engine: Engine;
let store: string;
let project: string;
let shots: string;

beforeAll(async () => {
  const root = await mkdtemp(path.join(tmpdir(), "homestudio-grouped-render-"));
  project = path.join(root, "project");
  shots = path.join(project, "shots");
  // A red clip and a blue one, a second each at 30 fps: what a picture shows of each can only come from its file.
  for (const color of ["red", "blue"]) {
    const shot = path.join(shots, color);
    await mkdir(shot, { recursive: true });
    execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-f", "lavfi", "-i", `color=c=${color}:size=640x360:rate=30:duration=1`, "-pix_fmt", "yuv420p", path.join(shot, "clip.mp4")]);
    await writeFile(path.join(shot, "manifest.json"), JSON.stringify({ recipe: `${color}.mjs`, parameters: {}, commit: "c0ffee", fps: 30, width: 640, height: 360, frames: 30, filmedAt: "2026-10-15T00:00:00.000Z" }));
    await writeFile(path.join(shot, "data.json"), JSON.stringify(Array.from({ length: 30 }, (_, frame) => ({ frame }))));
  }
}, 60_000);

beforeEach(async () => {
  store = await makeStore();
  const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: project, shotsDir: shots }] }, project, {});
  engine = await createEngine({ config, adapters: { fake: { create: () => new FakeProducer({ active: 0, peak: 0, log: [] }, "t") } }, commitOf: async () => null });
});

afterEach(async () => {
  await engine.close();
});

const call = (method: "GET" | "PUT" | "POST", url: string, payload?: unknown) => engine.app.inject({ method, url, payload: payload as never });
const json = async <T = CompositionDetail>(method: "GET" | "PUT" | "POST", url: string, payload?: unknown) => {
  const res = await call(method, url, payload);
  expect(res.statusCode, res.body).toBeLessThan(300);
  return res.json() as T;
};
const r3 = (n: number) => Math.round(n * 1000) / 1000;

/** "flat", red then blue with a caption on blue; "grouped", the same with the two grouped. */
async function made(): Promise<{ flat: CompositionDetail; grouped: CompositionDetail }> {
  const caption = { id: "say", kind: "caption", start: 0.25, duration: 0.5, text: "Blue", target: null, crop: { x: 0, y: 0, w: 1, h: 1 }, pad: 0, textAt: "bottom", mark: null };
  const shotsOf = [{ producer: "t", shot: "red" }, { producer: "t", shot: "blue" }];
  await json("POST", "/api/compositions", { name: "flat", shots: shotsOf });
  const flat = await json("PUT", "/api/compositions/flat/cues", { slot: "blue", cue: caption });
  await json("POST", "/api/compositions", { name: "grouped", shots: shotsOf });
  await json("PUT", "/api/compositions/grouped/cues", { slot: "blue", cue: caption });
  const grouped = await json("POST", "/api/compositions/grouped/scenes/group", { slots: ["red", "blue"] });
  return { flat, grouped };
}

const srcs = (html: string) => [...html.matchAll(/\bdata-composition-src="([^"]+)"/g)].map((m) => m[1]!);

describe("a grouped composition (review focus 2)", () => {
  it("places the same leaves at the same times as the same scenes flat", async () => {
    const { flat, grouped } = await made();
    const timing = (d: CompositionDetail) => placedLeaves(d.shotsInOrder).map((s) => [s.slot, s.start, s.seconds, s.elements.map((e) => r3(s.start + e.start))]);
    expect(grouped.shotsInOrder.map((s) => s.slot)).toEqual(["group"]);
    expect(timing(grouped)).toEqual(timing(flat));
    expect(timing(grouped)).toEqual([["red", 0, 1, []], ["blue", 1, 1, [1.25]]]);
  });

  it("plays its holder's copy in another format, its scenes' copies under it, and frames the leaves", async () => {
    await made();
    await json("POST", "/api/compositions/grouped/formats", { width: 360, height: 640 });
    // The player plays the format's root inlined (a scene inside a scene): made from the copies, the leaves' footage in it.
    const root = await call("GET", "/api/compositions/grouped/files/index.html?format=9x16");
    expect(root.statusCode).toBe(200);
    expect(root.body).toContain("refs/shots/t/blue/clip.mp4");
    expect(root.body).toContain('data-format="9x16"');
    const holder = await readFile(path.join(store, "compositions/grouped/homestudio-made/formats/9x16/compositions/group.html"), "utf8");
    expect(srcs(holder)).toEqual(["homestudio-made/formats/9x16/compositions/red.html", "homestudio-made/formats/9x16/compositions/blue.html"]);
    expect(holder).toMatch(/data-width="360"/);
    expect(await readFile(path.join(store, "compositions/grouped/homestudio-made/formats/9x16/compositions/blue.html"), "utf8")).toMatch(/data-width="360"/);
    const framing = await json<FramingScene[]>("GET", "/api/compositions/grouped/framing");
    expect(framing.map((s) => [s.slot, s.start, s.seconds])).toEqual([["red", 0, 1], ["blue", 1, 1]]);
  });

  it("lists every scene's times in the player's document, the leaves' under their own slots", async () => {
    const { grouped } = await made();
    const scopes = new Set(grouped.player!.times.map((t) => t.scope));
    expect(scopes).toContain("group");
    expect(grouped.player!.times.find((t) => t.scope === "blue" && t.id === "say")).toBeDefined();
    // The studio's player mounts only the hosts there when it loads: a scene inside a scene plays inlined, its footage in the document.
    const document = await call("GET", "/api/compositions/grouped/files/index.html");
    expect(document.statusCode).toBe(200);
    expect(document.body).toContain("refs/shots/t/blue/clip.mp4");
  });
});

describe.skipIf(!asked)("a grouped composition with the HyperFrames CLI", () => {
  /** The middle pixel of a picture, as red, green, blue. */
  const pixelOf = (file: string): number[] => [...execFileSync("ffmpeg", ["-loglevel", "error", "-i", file, "-vf", "crop=2:2:iw/2:ih/2,scale=1:1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { maxBuffer: 1024 })];
  const snapshot = async (name: string, at: number[]): Promise<string[]> => {
    const res = await engine.app.inject({
      method: "POST",
      url: "/mcp/compose",
      headers: { accept: "application/json, text/event-stream", "content-type": "application/json" },
      payload: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "snapshot", arguments: { name, at } } },
    });
    const result = res.json().result as { isError?: boolean; content: { text: string }[] };
    expect(result.isError, result.content[0]?.text).toBeFalsy();
    return (JSON.parse(result.content[0]!.text) as { files: string[] }).files.map((f) => path.join(store, "compositions", name, f));
  };

  it("snapshots the same pictures as the same scenes flat, and lints with no error", async () => {
    await made();
    const at = [0.25, 0.75, 1.25, 1.75];
    const flat = await snapshot("flat", at);
    const grouped = await snapshot("grouped", at);
    expect(grouped).toHaveLength(at.length);
    expect(flat).toHaveLength(at.length);
    for (const [i, t] of at.entries()) {
      const [a, b] = [pixelOf(flat[i]!), pixelOf(grouped[i]!)];
      for (const c of [0, 1, 2]) expect(Math.abs(a[c]! - b[c]!), `${t} s: flat ${a} against grouped ${b}`).toBeLessThanOrEqual(3);
    }
    // Red first, then blue.
    expect(pixelOf(grouped[0]!)[0]).toBeGreaterThan(150);
    expect(pixelOf(grouped[3]!)[2]).toBeGreaterThan(150);
    const folder = path.join(store, "compositions", "grouped");
    const unlink = await linkRefs(folder, { shots: () => shots, library: () => path.join(store, "library"), composition: (n) => path.join(store, "compositions", n) });
    const findings = await hyperframesLint(folder).finally(unlink);
    expect(findings.filter((f) => f.severity === "error")).toEqual([]);
  }, 300_000);
});
