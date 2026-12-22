import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { Workflow, WorkflowRun } from "@homestudio/contract/api";
import { EventHub } from "../src/events";
import { Store } from "../src/store";
import { Conductor } from "../src/workflows/conductor";
import type { NodeEntry, Ref } from "../src/workflows/nodes";
import { BUILTINS } from "../src/workflows/nodes/builtins";
import { clipAt, coarseLag, envelope, fft, fitDrift, levelOn, levelsOn, offsetOf, place } from "../src/workflows/nodes/sync";

/**
 * The Sync node (workflows map, tickets 291 and 302) on a throwaway store: pink noise cut from one long take at known starts, one
 * 3 dB louder, comes back within a frame and sure, other noise comes back unsure; the longest clip with no picture is the
 * reference unless one is pinned; a clip that covers a slice of the reference, starts before it or is longer than it is placed,
 * two rooms make two takes and a clip that matches neither is unplaced. And Continue with an edited value (291): a parked review item makes what it is given, checked
 * against its node's makes. Needs ffmpeg on PATH.
 */

const rec = (id: string): Ref => ({ kind: "recording", id });
type Synced = { reference: string; clips: { recording: string; offset_s: number; drift_ppm: number; confidence: number }[] };

describe("levelOn", () => {
  it("is a clip's loudness against the reference over the seconds they share, in dB", () => {
    const reference = Float64Array.from([1, 1, 4, 4, 1]);
    // The clip plays the reference's 2 to 4 s at a quarter of its power: 6 dB under.
    expect(levelOn(reference, Float64Array.from([1, 1, 0.25]), 2)).toBe(-6);
    expect(levelOn(reference, Float64Array.from([1]), 9)).toBeNull();
  });

  it("reads it over each 300 s of the reference, null where they share no sound", () => {
    const reference = new Float64Array(900).fill(1);
    // A clip from the reference's 200 s to 600 s, at its power for 200 s then a hundredth of it: 0 dB in the first 300 s,
    // 102 against 300 in the next (−4.7 dB), and nothing after (dropped from the end).
    const clip = Float64Array.from({ length: 400 }, (_, s) => (s < 200 ? 1 : 0.01));
    expect(levelsOn(reference, clip, 200)).toEqual([0, -4.7]);
    expect(levelsOn(reference, clip, 650)).toEqual([null, null, -1]);
  });
});

describe("the fft", () => {
  it("is its own inverse, times n", () => {
    const re = Float64Array.from({ length: 8 }, (_, i) => Math.sin(i) + i);
    const im = new Float64Array(8);
    const was = Array.from(re);
    fft(re, im);
    fft(re, im, true);
    re.forEach((v, i) => expect(v / 8).toBeCloseTo(was[i]!, 9));
  });

  it("finds a shift of noise, gain and all, and is unsure of other noise", () => {
    let seed = 7;
    const noise = (n: number) => Float32Array.from({ length: n }, () => ((seed = (seed * 16807) % 2147483647) / 2147483647) - 0.5);
    const take = noise(4000 * 40);
    const reference = take.subarray(4000 * 5, 4000 * 35);
    const later = take.subarray(4000 * 12.5).map((v) => v * 1.41);
    expect(offsetOf(reference, later, 4000, 10).offset_s).toBeCloseTo(7.5, 3);
    expect(offsetOf(reference, later, 4000, 10).confidence).toBeGreaterThan(0.8);
    expect(offsetOf(reference, take.subarray(0, 4000 * 20), 4000, 10).offset_s).toBeCloseTo(-5, 3);
    expect(offsetOf(reference, noise(4000 * 20), 4000, 10).confidence).toBeLessThan(0.3);
  });

  it("finds a slice of a long envelope at a late lag, and a clip that starts before the reference at a negative one, and is unsure of other sound", () => {
    let seed = 3;
    const noise = (n: number) => Float32Array.from({ length: n }, () => ((seed = (seed * 16807) % 2147483647) / 2147483647) - 0.5);
    // Bursts, so the envelope has something to match: noise with loud stretches at random places.
    const loud = (seconds: number) => {
      const x = noise(4000 * seconds);
      for (let at = 0; at < x.length; ) {
        const length = Math.round((0.2 + 2 * (noise(1)[0]! + 0.5)) * 4000);
        for (let i = at; i < Math.min(x.length, at + length); i++) x[i]! *= 8;
        at += length + Math.round((0.5 + 4 * (noise(1)[0]! + 0.5)) * 4000);
      }
      return x;
    };
    const take = loud(600);
    const reference = envelope(take.subarray(4000 * 100, 4000 * 500), 4000);
    const slice = coarseLag(reference, envelope(take.subarray(4000 * 400, 4000 * 440), 4000));
    expect(slice.lag_s).toBeCloseTo(300, 1);
    expect(slice.ratio).toBeGreaterThan(2);
    expect(coarseLag(reference, envelope(take.subarray(4000 * 60, 4000 * 140), 4000)).lag_s).toBeCloseTo(-40, 1);
    expect(coarseLag(reference, envelope(loud(60), 4000)).ratio).toBeLessThan(2);
  });
});

describe("the drift fit", () => {
  it("fits the line most points lie on, past a wrong peak and an echo, and no slope over a short span", () => {
    const points = Array.from({ length: 12 }, (_, i) => ({ t: 30 + i * 200, offset: 51.8 + (30 + i * 200) * 30e-6 }));
    points[3]!.offset += 1.5;
    points[7]!.offset += 0.02;
    const fit = fitDrift(points)!;
    expect(fit.offset_s).toBeCloseTo(51.8, 4);
    expect(fit.drift_ppm).toBeCloseTo(30, 1);
    expect(fit.residual_ms).toBeLessThan(0.1);
    const short = fitDrift([{ t: 10, offset: 5 }, { t: 100, offset: 5.02 }, { t: 200, offset: 5.01 }])!;
    expect(short).toMatchObject({ offset_s: 5.01, drift_ppm: 0 });
    expect(fitDrift([])).toBeNull();
  });
});

describe("a run with a Sync step", () => {
  let store: Store;
  const at = (file: string) => store.path(`library/gig/${file}`);
  const ffmpeg = (...args: string[]) => execFileSync("ffmpeg", ["-v", "error", "-y", ...args]);
  const review: NodeEntry = {
    ...BUILTINS.find((n) => n.id === "review")!,
    takes: [{ name: "offsets", kind: "offsets", description: "" }],
    makes: [{ name: "offsets", kind: "offsets", description: "" }],
    outputs: (_answer, inputs) => ({ offsets: inputs.offsets! }),
  };
  const conductor = (nodes = BUILTINS) => new Conductor({ store, nodes: () => nodes, call: async (tool: string) => (tool === "library" ? { folders: [{ recordings: ["cam-b.mp4", "cam-a1.mp4", "cam-x.mp4"].map((f) => ({ path: `gig/${f}`, kind: "video" })) }] } : {}), hub: new EventHub(), job: async () => null, cancelJob: () => undefined, exists: () => false, compositionHead: async () => null });
  const flow = (nodes: Workflow["nodes"]): Workflow => ({ id: "gig", name: "Gig", inputs: { clips: "recording" }, nodes });
  const until = async (c: Conductor, id: string, done: (r: WorkflowRun) => boolean): Promise<WorkflowRun> => {
    for (let i = 0; ; i++) {
      const run = (await c.get(id))!;
      if (done(run)) return run;
      if (i > 500) throw new Error(JSON.stringify(run.items.map((x) => [x.id, x.state, x.error])));
      await new Promise((r) => setTimeout(r, 20));
    }
  };
  const clips = ["recorder.wav", "cam-a.m4a", "cam-b.mp4", "other.wav"].map((f) => rec(`gig/${f}`));

  beforeAll(async () => {
    store = new Store(await mkdtemp(path.join(tmpdir(), "homestudio-workflow-sync-")));
    await mkdir(store.path("library/gig"), { recursive: true });
    const take = at("take.wav");
    ffmpeg("-f", "lavfi", "-i", "anoisesrc=d=80:c=pink:seed=11:a=0.3", "-ar", "48000", take);
    // The recorder from 10 s of the take; cam-a from 40 s (+30 s on it), 3 dB louder; cam-b from 2.7 s (−7.3 s), with a picture.
    ffmpeg("-ss", "10", "-t", "60", "-i", take, at("recorder.wav"));
    ffmpeg("-ss", "40", "-t", "30", "-i", take, "-af", "volume=3dB", at("cam-a.m4a"));
    ffmpeg("-f", "lavfi", "-i", "color=c=blue:s=160x90:r=25", "-ss", "2.7", "-t", "40", "-i", take, "-map", "0:v", "-map", "1:a", "-shortest", "-pix_fmt", "yuv420p", at("cam-b.mp4"));
    ffmpeg("-f", "lavfi", "-i", "anoisesrc=d=30:c=pink:seed=99:a=0.3", at("other.wav"));
    // Two rooms, each one long take: A (300 s) and B (200 s). Reference A is A from 30 to 270 s, so a clip's offset is its start in the take minus 30.
    const room = (name: string, seed: number, seconds: number) => ffmpeg("-f", "lavfi", "-i", `anoisesrc=d=${seconds}:c=pink:seed=${seed}:a=0.3`, "-ar", "16000", at(name));
    const cut = (from: string, name: string, start: number, length: number, ...more: string[]) => ffmpeg("-ss", String(start), "-t", String(length), "-i", at(from), ...more, at(name));
    const picture = (name: string, from: string, start: number, length: number) =>
      ffmpeg("-f", "lavfi", "-i", "color=c=blue:s=160x90:r=25", "-ss", String(start), "-t", String(length), "-i", at(from), "-map", "0:v", "-map", "1:a", "-shortest", "-pix_fmt", "yuv420p", at(name));
    room("room-a.wav", 21, 300);
    room("room-b.wav", 22, 200);
    room("room-x.wav", 23, 60);
    cut("room-a.wav", "ref-a.wav", 30, 240);
    cut("room-a.wav", "late-a.m4a", 200, 40, "-af", "volume=6dB"); // 170 s on ref-a, inside it
    cut("room-a.wav", "pre-a.wav", 0, 60); // −30 s: starts before ref-a
    cut("room-a.wav", "long-a.wav", 10, 280); // −20 s, longer than ref-a
    picture("cam-a1.mp4", "room-a.wav", 60, 40); // 30 s
    cut("room-b.wav", "ref-b.wav", 0, 200);
    cut("room-b.wav", "late-b.m4a", 100, 40); // 100 s on ref-b
    picture("cam-x.mp4", "room-x.wav", 0, 40); // another room: fits neither
    // A room of 400 s at 25 kHz and a clip of it from 20 s whose clock runs 40 ppm fast: 25 001 samples of the room in each of its seconds (ticket 319).
    ffmpeg("-f", "lavfi", "-i", "anoisesrc=d=400:c=pink:seed=31:a=0.3", "-ar", "25000", at("room-d.wav"));
    ffmpeg("-ss", "20", "-t", "370", "-i", at("room-d.wav"), "-af", "asetrate=25001,aresample=25000", at("drift-d.m4a"));
  }, 60_000);

  it("gives each clip's offset on the pinned reference, sure of the three and unsure of the other", async () => {
    const c = conductor();
    let run = await c.run(flow([{ id: "sync", node: "sync", params: { reference: "gig/recorder.wav" } }]), { input: { clips } });
    expect(run.items.map((i) => i.id)).toEqual(["sync@run"]);
    run = await until(c, run.id, (r) => r.state !== "running");
    const offsets = run.items[0]!.outputs!.offsets as Ref;
    const data = offsets.data as Synced;
    expect(offsets).toMatchObject({ kind: "offsets", id: "gig/recorder.wav" });
    const by = Object.fromEntries(data.clips.map((x) => [x.recording.slice(4), x]));
    expect(by["recorder.wav"]).toEqual({ recording: "gig/recorder.wav", offset_s: 0, drift_ppm: 0, residual_ms: 0, level_db: 0, confidence: 1 });
    // cam-a is the take 3 dB louder (two-new-shows 437).
    expect(Math.abs((by["cam-a.m4a"] as unknown as { level_db: number }).level_db - 3)).toBeLessThan(0.5);
    // A clip of 30 s is too short to read a drift from.
    expect(by["cam-a.m4a"]!.drift_ppm).toBe(0);
    expect(Math.abs(by["cam-a.m4a"]!.offset_s - 30)).toBeLessThan(0.04);
    expect(Math.abs(by["cam-b.mp4"]!.offset_s + 7.3)).toBeLessThan(0.04);
    for (const f of ["cam-a.m4a", "cam-b.mp4"]) expect(by[f]!.confidence).toBeGreaterThan(0.6);
    expect(by["other.wav"]!.confidence).toBeLessThan(0.3);
  }, 60_000);

  it("takes the longest clip with no picture as the reference when none is pinned, and refuses a pin that isn't a clip", async () => {
    const c = conductor();
    let run = await c.run(flow([{ id: "sync", node: "sync" }]), { input: { clips: clips.slice(0, 3) } });
    run = await until(c, run.id, (r) => r.state !== "running");
    const data = (run.items[0]!.outputs!.offsets as Ref).data as Synced;
    expect(data.reference).toBe("gig/recorder.wav");
    expect(Math.abs(data.clips.find((x) => x.recording === "gig/cam-a.m4a")!.offset_s - 30)).toBeLessThan(0.04);
    run = await c.run(flow([{ id: "sync", node: "sync", params: { reference: "gig/nope.wav" } }]), { input: { clips: clips.slice(0, 2) } });
    run = await until(c, run.id, (r) => r.state !== "running");
    expect(run.items[0]).toMatchObject({ state: "failed", error: 'The reference "gig/nope.wav" isn\'t one of the clips.' });
  }, 60_000);

  it("places a clip that covers a slice of the reference, one that starts before it and one that is longer than it", async () => {
    const c = conductor();
    let run = await c.run(flow([{ id: "sync", node: "sync", params: { reference: "gig/ref-a.wav" } }]), { input: { clips: ["ref-a.wav", "late-a.m4a", "pre-a.wav", "long-a.wav"].map((f) => rec(`gig/${f}`)) } });
    run = await until(c, run.id, (r) => r.state !== "running");
    const data = (run.items[0]!.outputs!.offsets as Ref).data as Synced;
    const by = Object.fromEntries(data.clips.map((x) => [x.recording.slice(4), x]));
    for (const [f, at] of [["late-a.m4a", 170], ["pre-a.wav", -30], ["long-a.wav", -20]] as const) {
      expect(Math.abs(by[f]!.offset_s - at), f).toBeLessThan(0.04);
      expect(by[f]!.confidence, f).toBeGreaterThan(0.6);
    }
  }, 60_000);

  it("makes one take per room recorder, each clip on the one it overlaps, and names a clip that fits none", async () => {
    const c = conductor();
    const input = ["late-b.m4a", "cam-x.mp4", "cam-a1.mp4", "ref-b.wav", "late-a.m4a", "ref-a.wav"].map((f) => rec(`gig/${f}`));
    let run = await c.run(flow([{ id: "sync", node: "sync" }]), { input: { clips: input } });
    run = await until(c, run.id, (r) => r.state !== "running");
    const takes = run.items[0]!.outputs!.offsets as Ref[];
    expect(takes.map((t) => t.id)).toEqual(["gig/ref-a.wav", "gig/ref-b.wav"]);
    const [a, b] = takes.map((t) => t.data as Synced & { unplaced?: { recording: string; ratio: number }[] });
    expect(a!.clips.map((x) => x.recording)).toEqual(["gig/cam-a1.mp4", "gig/late-a.m4a", "gig/ref-a.wav"]);
    expect(b!.clips.map((x) => x.recording)).toEqual(["gig/late-b.m4a", "gig/ref-b.wav"]);
    expect(Math.abs(a!.clips[0]!.offset_s - 30)).toBeLessThan(0.04);
    expect(Math.abs(a!.clips[1]!.offset_s - 170)).toBeLessThan(0.04);
    expect(Math.abs(b!.clips[0]!.offset_s - 100)).toBeLessThan(0.04);
    const unplaced = [...(a!.unplaced ?? []), ...(b!.unplaced ?? [])];
    expect(unplaced.map((u) => u.recording)).toEqual(["gig/cam-x.mp4"]);
    expect(unplaced[0]!.ratio).toBeLessThan(2);
  }, 60_000);

  it("reads a clip's clock drift along the overlap, and places a moment late in it within 2 ms (ticket 319)", async () => {
    const [take] = await place([{ recording: "room-d.wav", file: at("room-d.wav"), picture: false }, { recording: "drift-d.m4a", file: at("drift-d.m4a"), picture: false }], null);
    const clip = take!.clips.find((c) => c.recording === "drift-d.m4a")!;
    expect(Math.abs(clip.offset_s - 20)).toBeLessThan(0.002);
    expect(Math.abs(clip.drift_ppm - 40)).toBeLessThan(3);
    expect(clip.residual_ms).toBeLessThan(1);
    // A short at the room's 350 to 380 s is cut at its middle: the clip's second there is (365 − 20) / 1.00004, 14 ms before 345.
    expect(Math.abs(clipAt(clip, 365) - 345 / 1.00004)).toBeLessThan(0.002);
  }, 60_000);

  it("continues a parked review with an edited value, checked against what its node makes", async () => {
    const nodes = [...BUILTINS.filter((n) => n.id !== "review"), review];
    const c = conductor(nodes);
    let run = await c.run(flow([{ id: "sync", node: "sync", params: { reference: "gig/recorder.wav" } }, { id: "review", node: "review", from: { offsets: "sync.offsets" } }]), { input: { clips: clips.slice(0, 2) } });
    run = await until(c, run.id, (r) => r.state === "parked");
    const item = run.items.find((i) => i.state === "parked")!.id;
    const nudged: Ref = { kind: "offsets", id: "gig/recorder.wav", data: { reference: "gig/recorder.wav", clips: [{ recording: "gig/recorder.wav", offset_s: 0, confidence: 1 }, { recording: "gig/cam-a.m4a", offset_s: 30.04, confidence: 1 }] } };
    await expect(c.continue(run.id, null, { offsets: nudged })).rejects.toThrow("one item that waits on a review");
    await expect(c.continue(run.id, item, { approved: nudged })).rejects.toThrow('outputs.approved: "review" makes no "approved"');
    await expect(c.continue(run.id, item, { offsets: { kind: "composition", id: "x" } })).rejects.toThrow("outputs.offsets: a offsets is wanted");
    await expect(c.continue(run.id, item, { offsets: [nudged] })).rejects.toThrow("outputs.offsets: one value is wanted");
    await expect(c.continue(run.id, item, { offsets: { ...nudged, data: { reference: "gig/recorder.wav", clips: [{ recording: "gig/cam-a.m4a", offset_s: "30" }] } } })).rejects.toThrow("outputs.offsets.data: { reference, clips");
    expect((await c.get(run.id))!.items.find((i) => i.id === item)!.state).toBe("parked");
    run = await c.continue(run.id, item, { offsets: nudged });
    expect(run.items.find((i) => i.id === item)).toMatchObject({ state: "done", outputs: { offsets: nudged } });
    expect(run.state).toBe("done");
  }, 60_000);
});
