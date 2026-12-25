import path from "node:path";
import { describe, expect, it } from "vitest";
import { withPreset } from "@homestudio/contract/api";
import { PrepCatalog } from "../src/prep/catalog";
import type { Machine } from "../src/prep/machine";
import { BUILTIN_WORKFLOWS } from "../src/workflows/builtins";
import { nodeRegistry, stampNodes } from "../src/workflows/nodes";
import { BUILTINS } from "../src/workflows/nodes/builtins";
import { check } from "../src/workflows/run";
import { encoderArgs } from "../../prep-modules/clean-picture-ffmpeg/encoder.mjs";

/** What each step says it needs (561): the machine's report on the real registry and prep modules, with a Mac and a Windows stand-in. */

const base = { arch: "x64", memoryGB: 16, hasCuda: async () => false, env: () => undefined, check: async () => ({ ok: true }) };
const mac: Machine = { ...base, platform: "darwin", arch: "arm64", hasBinary: async () => true };
const windows: Machine = { ...base, platform: "win32", hasBinary: async (n) => n !== "swift" };
const modules = path.join(import.meta.dirname, "../../prep-modules");

/** `without`: module ids taken from the catalog, as if their runtime weren't shipped on that machine. */
const report = async (machine: Machine, without: string[] = []) => {
  const scanned = new PrepCatalog({ builtin: [modules], machine });
  await scanned.scan();
  const catalog = { entries: () => scanned.entries().filter((e) => !without.includes(e.id)) };
  const list = nodeRegistry([], catalog, BUILTINS.map((n) => ({ ...n, tool: null }))).list();
  return { nodes: await stampNodes(list, catalog, machine) };
};

describe("what this machine can run", () => {
  it("lists the five Mac-only steps as unavailable on Windows, and the one for an NVIDIA card where there is none, each with its reason", async () => {
    const { nodes } = await report(windows);
    const off = nodes.filter((n) => n.runs && !n.runs.ok);
    expect(off.map((n) => n.id).sort()).toEqual(["audio-events.soundanalysis", "cut-out.corridorkey", "cut-out.person-vision", "people-boxes.vision", "speaking.light-asd", "who-said"]);
    for (const n of off) expect((n.runs as { why: string }).why, n.id).toMatch(n.id === "cut-out.corridorkey" ? /needs cuda/ : /needs darwin, this is win32/);
    expect((nodes.find((n) => n.id === "who-said")!.runs as { why: string }).why).toMatch(/Light-ASD/);
  });

  it("says swift is missing on a Mac that has none, and the same steps run on a Mac with it", async () => {
    const noSwift: Machine = { ...mac, hasBinary: async (n) => n !== "swift" };
    expect((await report(noSwift)).nodes.find((n) => n.id === "who-said")!.runs).toMatchObject({ ok: false, why: expect.stringContaining('needs "swift" on PATH') });
    const { nodes } = await report(mac);
    // All but the one for an NVIDIA card, which no Mac has.
    expect(nodes.filter((n) => n.runs && !n.runs.ok).map((n) => n.id)).toEqual(["cut-out.corridorkey"]);
    expect(nodes.some((n) => n.lacks)).toBe(false);
  });

  it("names the tracks a step goes without here, and what it does instead", async () => {
    const { nodes } = await report(windows);
    const by = (id: string) => nodes.find((n) => n.id === id)!;
    expect(by("follow-speakers").lacks).toEqual(["speaking"]);
    expect(by("follow-speakers").needs!.without).toBe("centre framing");
    expect(by("carousel").lacks).toEqual(["pose"]);
    expect(by("carousel").runs).toEqual({ ok: true });
  });

  it("checks Find moments' Stand-up preset on Windows: it validates, and says which checks it skips", async () => {
    const { nodes } = await report(windows);
    const named = { workflow: (id: string) => BUILTIN_WORKFLOWS.find((w) => w.id === id) };
    const fm = BUILTIN_WORKFLOWS.find((w) => w.id === "find-moments")!;
    const result = check(withPreset(fm, "stand-up")!, nodes as never, named);
    expect(result.problems).toEqual([]);
    expect(result.notes.length).toBeGreaterThan(0);
    expect(result.notes.join("\n")).toMatch(/"Camera follows who talks" has no speaking track here, so centre framing/);
    expect(result.notes.join("\n")).toMatch(/"Export a carousel" has no pose track here/);
    // The ONNX laugh reader runs on Windows, so the picks keep their laughs there; without it, Pick units goes on the words alone, with a note.
    const noLaughs = check(withPreset(fm, "stand-up")!, (await report(windows, ["audio-events.onnx"])).nodes as never, named);
    expect(noLaughs.problems).toEqual([]);
    expect(noLaughs.notes.join("\n")).toMatch(/"Ask Claude: pick moments"[^\n]*no audio-events track here, so it picks from the words alone/);
    // On a Mac there is nothing to say.
    expect(check(withPreset(fm, "stand-up")!, (await report(mac)).nodes as never, named).notes).toEqual([]);
  });

  it("refuses a workflow that holds a step this machine can't run", async () => {
    const { nodes } = await report(windows);
    const result = check({ id: "w", name: "w", nodes: [{ id: "a", node: "audio-events.soundanalysis", from: { recording: "r", audio: "a" } }], inputs: { r: { kind: "recording" }, a: { kind: "artifact" } } } as never, nodes as never);
    expect(result.problems.join(" ")).toMatch(/can't run on this machine: needs darwin, this is win32/);
  });
});

describe("clean-picture's encoder", () => {
  it("is VideoToolbox where ffmpeg lists it, and libx265 with a crf where it doesn't", () => {
    expect(encoderArgs(" V....D hevc_videotoolbox    VideoToolbox H.265 Encoder\n V....D libx265 x", 65)).toEqual(["-c:v", "hevc_videotoolbox", "-q:v", "65"]);
    expect(encoderArgs(" V....D libx265    libx265 H.265\n", 65)).toEqual(["-c:v", "libx265", "-crf", "23", "-preset", "medium"]);
    expect(encoderArgs("", 100)[3]).toBe("14");
    expect(encoderArgs("", 1)[3]).toBe("40");
  });
});

describe("a step that reads a track only when asked to", () => {
  it("says nothing of laughs to a Talk preset, which has no curve", async () => {
    const { nodes } = await report(windows, ["audio-events.onnx"]);
    const fm = BUILTIN_WORKFLOWS.find((w) => w.id === "find-moments")!;
    const named = { workflow: (id: string) => BUILTIN_WORKFLOWS.find((w) => w.id === id) };
    expect(check(withPreset(fm, "talk")!, nodes as never, named).notes.join("\n")).not.toMatch(/pick moments/);
  });
});
