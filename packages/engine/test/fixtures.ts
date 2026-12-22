import { mkdir, mkdtemp, realpath, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Producer } from "@homestudio/contract";
import type { Adapters } from "../src/adapter";
import { ProducerUnavailable } from "../src/errors";

/** A producer with nothing to talk to, as a project with no Editor open: every call is refused and its status throws, so it reads offline. */
export const offlineProducer = (): Producer => {
  const refused = () => Promise.reject(new ProducerUnavailable("not_ready", "Nothing to talk to."));
  return { describe: refused, catalog: refused, check: refused, film: refused, status: () => Promise.reject(new Error("No Editor is open for this project.")) };
};

/** A registry under the key the test configs name. The engine's tests need an adapter, not Unity: the Unity adapter's own tests live in its package. */
export const UNITY: Adapters = { unity: { create: offlineProducer } };

export const manifest = (over: Record<string, unknown> = {}) => ({
  recipe: "Assets/Scripts/Editor/Cli/Shots/Recipes/ShootingRange.cs",
  parameters: { seconds: 2, size: "1920x1080" },
  commit: "c7e61e3b7f330397a3969b47c638fe2c8457e19d",
  fps: 30,
  width: 1920,
  height: 1080,
  frames: 3,
  filmedAt: "2026-09-30T20:41:53.516Z",
  ...over,
});

/** One mark as the UI sends it, with any field changed. */
export const mark = (over: Record<string, unknown> = {}) => ({
  id: "m1",
  kind: "zoom",
  pin: { type: "frame", frame: 12 },
  text: "Punch in",
  target: null,
  crop: { x: 0.35, y: 0.3, w: 0.3, h: 0.4 },
  pad: 0.25,
  textAt: "bottom",
  ...over,
});

export const rows = [
  { frame: 0, t: 0, x: 1, up: false, tag: "a", regions: { p1: null } },
  { frame: 1, t: 0.033, x: 3, up: true, tag: "a", regions: { p1: null } },
  { frame: 2, t: 0.066, x: 2, up: true, tag: "a", regions: { p1: null } },
];

const json = (file: string, value: unknown) => writeFile(file, JSON.stringify(value));

/** Where a test's store goes: inside a fresh temp folder, not created yet, as the store is on first use. */
export async function makeStore(): Promise<string> {
  return path.join(await realpath(await mkdtemp(path.join(tmpdir(), "homestudio-store-"))), "store");
}

/** Writes one shot folder (`exp/case` or `name`) under `shots`: .json files as JSON, the rest as text. */
async function writeShot(shots: string, id: string, files: Record<string, unknown>): Promise<void> {
  const dir = path.join(shots, ...id.split("/"));
  await mkdir(dir, { recursive: true });
  for (const [name, value] of Object.entries(files)) {
    if (name.endsWith(".json")) await json(path.join(dir, name), value);
    else await writeFile(path.join(dir, name), value as string);
  }
}

/** a game's experiment.json for `exp`, as filming wrote it beside its two shots. */
const expExperiment = {
  experiment: "exp",
  about: "Two heights.",
  recipe: "turn",
  axes: [{ name: "height", parameter: "tuning", knob: "height", values: [1, 2] }],
  shots: [
    { shot: "exp/a", values: { height: 1 }, parameters: {} },
    { shot: "exp/b", values: { height: 2 }, parameters: {} },
  ],
};

/** A producer project with a shots folder shaped like a game's video/shots/. Returns its real path. */
export async function makeProducer(): Promise<{ project: string; shots: string }> {
  const project = await realpath(await mkdtemp(path.join(tmpdir(), "homestudio-")));
  const shots = path.join(project, "video", "shots");
  const shot = (id: string, files: Record<string, unknown>) => writeShot(shots, id, files);

  await shot("alpha", { "manifest.json": manifest(), "clip.mp4": "0123456789", "data.json": rows });
  await shot("still-one", { "manifest.json": manifest({ frames: 1 }), "still.png": "png", "data.json": rows.slice(0, 1) });
  await shot("no-manifest", { "clip.mp4": "0123456789", "data.json": rows });
  await shot("bad-manifest", { "manifest.json": { recipe: "x" }, "clip.mp4": "0123456789" });
  await shot("short-data", { "manifest.json": manifest({ frames: 9 }), "clip.mp4": "0123456789", "data.json": rows });
  await shot("exp/a", { "manifest.json": manifest(), "clip.mp4": "0123456789", "data.json": rows });
  await shot("exp/b", { "manifest.json": manifest(), "clip.mp4": "0123456789", "data.json": rows });
  await json(path.join(shots, "exp", "experiment.json"), expExperiment);
  await mkdir(path.join(shots, "empty"), { recursive: true });
  await mkdir(path.join(shots, ".hidden"), { recursive: true });

  // A shot whose clip is a symlink out of the shots folder.
  await mkdir(path.join(shots, "evil"), { recursive: true });
  await writeFile(path.join(project, "secret.txt"), "secret");
  await symlink(path.join(project, "secret.txt"), path.join(shots, "evil", "clip.mp4"));
  await json(path.join(shots, "evil", "manifest.json"), manifest());

  return { project, shots };
}

/**
 * A producer whose shots are grouped every way the browser meets: a loose shot, an experiment a game
 * wrote (`exp`), a folder of shots with no experiment.json (`loose-exp`, where `a-2` is `a` filmed
 * again), and a folder HomeStudio's own experiment definition could name (`cover-proof`).
 */
export async function makeGroupedProducer(): Promise<{ project: string; shots: string }> {
  const project = await realpath(await mkdtemp(path.join(tmpdir(), "homestudio-grouped-")));
  const shots = path.join(project, "video", "shots");
  const filmed = { "manifest.json": manifest(), "clip.mp4": "0123456789" };

  await writeShot(shots, "alpha", filmed);
  for (const id of ["exp/a", "exp/b", "loose-exp/a", "loose-exp/a-2", "loose-exp/b", "cover-proof/a-home-run", "cover-proof/a-home-run-2"]) {
    await writeShot(shots, id, filmed);
  }
  await json(path.join(shots, "exp", "experiment.json"), expExperiment);
  return { project, shots };
}
