import { execFileSync } from "node:child_process";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CompositionDetail, CutRange, CutRangeAnswer, NarrationBrief, SourceCuts, WorkflowRun } from "@homestudio/contract/api";
import { mark, unkept } from "../src/compositions/ranges";
import { EventHub } from "../src/events";
import { Store } from "../src/store";
import { BUILTIN_WORKFLOWS } from "../src/workflows/builtins";
import { Conductor, type ConductorOptions } from "../src/workflows/conductor";
import type { StepDef } from "../src/workflows/nodes";
import { BUILTINS } from "../src/workflows/nodes/builtins";
import type { Workflow } from "../src/workflows/run";
import { type BitsEngine, startBits } from "./bits-fixtures";

/**
 * What the owner changed by hand on a clip is there after Find clips ran again on the same recording (one-look-fast 790): its end, its
 * words, its title and its framing, and the clip isn't there twice. The marking and everything after it are the shipped Find clips' steps
 * and the words are checked by the shipped step, their tools a real engine's over a real recording. Stood in for: what Claude answers, the
 * finding (one step making the units), the sound and picture work and the renders. Needs ffmpeg on PATH.
 */

let b: BitsEngine;
const show = "night";
beforeAll(async () => {
  b = await startBits();
  expect((await b.call("POST", "/api/compositions", { name: show, shots: [], width: 90, height: 160 })).statusCode).toBe(201);
  expect((await b.call("POST", `/api/compositions/${show}/recordings`, { recording: "devlog/set.mp4" })).statusCode).toBeLessThan(300);
}, 120_000);
afterAll(() => b.close());

type Unit = { id: string; title: string; from: number; to: number };
const step = (id: string) => BUILTINS.find((n) => n.id === id)!;
const cuts = async () => ((await b.call("GET", `/api/compositions/${show}/cuts`)).json() as SourceCuts).ranges;
const cutNamed = async (name: string) => (await cuts()).find((r) => r.name === name)!;
const words = async () => ((await b.call("GET", `/api/compositions/${show}/narration`)).json() as NarrationBrief).voices[0]!;
const camera = async () => ((await b.call("GET", `/api/compositions/${show}`)).json() as CompositionDetail).shotsInOrder.flatMap((s) => s.camera);

/** Find clips run once to its end over the show, finding `units`; Claude would correct `said`. */
async function find(units: Unit[], said: { id: string; text: string }[]): Promise<WorkflowRun> {
  const found = {
    ...step("format"), id: "found", needs: undefined, takes: [], makes: [{ name: "units", kind: "bit", description: "The units.", list: true }], params: { type: "object", properties: {} }, before: undefined, args: () => null,
    outputs: () => ({ units: units.map(({ id, ...u }) => ({ kind: "bit", id, data: { recording: "devlog/set.mp4", ...u } })) }),
  } as unknown as StepDef;
  const check = step("check-words");
  const answered = { ...check, run: (i, p, ctx) => check.run!(i, { ...p, prompt: "{words}" }, { ...ctx, ask: async () => ({ ok: true, output: { sure: said.map((s) => ({ ...s, hide: [], slur: false, why: "misheard" })), unsure: [] } }) as never }) } as StepDef;
  const shipped = BUILTIN_WORKFLOWS.find((w) => w.id === "find-moments")!;
  const finding: Workflow = {
    id: "find-moments", name: "Find clips", inputs: { composition: "composition" },
    nodes: [
      { id: "found", node: "found" },
      { id: "words", node: "check-words", from: { composition: "composition" } },
      ...shipped.nodes.slice(shipped.nodes.findIndex((n) => n.id === "cut")).map((n) => (n.id === "cut" ? { ...n, from: { bit: "found.units", composition: "words.composition" } } : n)),
    ],
  };
  const call: ConductorOptions["call"] = async (name, args, at) => {
    if (name === "clean_sound" || name === "better_picture") return {};
    if (name === "render_cut") return { jobs: [{ id: "job", state: "done", composition: show, format: "9x16", cut: args.id }] };
    const tool = b.engine.operations.tools(true).find((t) => t.name === name)!;
    const { status, body } = await tool.call(args, "127.0.0.1:80", undefined, at ? { "x-homestudio-run": JSON.stringify(at) } : undefined);
    if (status >= 300) throw new Error(`${name} ${status}: ${JSON.stringify(body)}`);
    return body;
  };
  const store = new Store(await mkdtemp(path.join(tmpdir(), "homestudio-hand-edits-")));
  const c = new Conductor({ store, nodes: () => [...BUILTINS.filter((n) => n.id !== "check-words"), answered, found], call, hub: new EventHub(), job: async (id) => ({ id, state: "done" }) as never, cancelJob: () => undefined, exists: () => true, compositionHead: async () => null, log: () => undefined });
  const { id } = await c.run(finding, { input: { composition: { kind: "composition", id: show } } });
  for (let i = 0; ; i++) {
    const r = (await c.get(id))!;
    const failed = r.items.filter((x) => x.state === "failed");
    if (failed.length || i > 2000) throw new Error(`Stuck: ${JSON.stringify(r.items.map((x) => [x.id, x.state, x.error]))}`);
    // Every clip cut and its camera done, or skipped for a clip that was kept; its look and its Review come after, and are no part of this.
    if (["cut", "follow-speakers"].every((n) => r.items.filter((x) => x.id.replace(/^finish\//, "").startsWith(`${n}@`) && (x.state === "done" || x.state === "skipped")).length === units.length)) {
      await c.stop();
      return r;
    }
    await new Promise((go) => setTimeout(go, 50));
  }
}

const hand = async (method: "POST" | "PUT", url: string, body: unknown) => {
  const r = await b.call(method, `/api/compositions/${show}/${url}`, body);
  expect(r.statusCode, r.body).toBeLessThan(300);
  return r.json() as CutRangeAnswer;
};

describe("hand edits and a later run (790)", { timeout: 120_000 }, () => {
  it("keeps a clip's end, words, title and framing changed by hand, and never adds the clip a second time", async () => {
    await find([{ id: "u0", title: "Opener", from: 1, to: 5 }, { id: "u1", title: "Middle", from: 9, to: 13 }], [{ id: "w1", text: "Eye" }]);
    expect((await cuts()).map((r) => r.name)).toEqual(["Opener", "Middle"]);
    // A run's own correction is no hand edit: a later run may still change it.
    expect((await words()).words.map((w) => w.text)).toEqual(["so", "Eye", "said", "no", "later"]);

    const { id } = await cutNamed("Middle");
    await hand("POST", `cuts/ranges/${id}/edges`, { to: 15 });
    await hand("PUT", `cuts/ranges/${id}/name`, { name: "  The best   bit " });
    await hand("POST", `cuts/ranges/${id}/frame`, { by: 0.1 });
    const v = await words();
    expect((await b.call("PATCH", `/api/compositions/${show}/audio/files/${encodeURIComponent(v.file)}/transcript/words/w3`, { text: "Noah" })).statusCode).toBeLessThan(300);
    const mine = await cutNamed("The best bit");
    const framed = (await camera()).filter((k) => k.t < 16);
    expect(mine).toMatchObject({ to: 15, framed: 0.1 });
    // A 9:16 frame of a 16:9 picture shows the middle 0.316 of it; the close shots of whoever speaks sat at its left edge. All of the clip a
    // tenth further right, and nothing outside it.
    expect(framed.filter((k) => k.t >= 9 && k.t < 15).map((k) => [k.t, k.crop?.x])).toEqual([[9, 0.442], [9.95, 0.1], [10.55, 0.1]]);
    expect(framed.filter((k) => k.t < 9 && k.crop).every((k) => k.crop!.x === 0)).toBe(true);
    expect(framed.at(-1)).toMatchObject({ t: 15, do: "wide" });

    // The same moment under another place in the list, an edge a little off; another clip under the id the changed one had.
    await find([{ id: "u0", title: "Middle again", from: 8.8, to: 13.2 }, { id: "u1", title: "Closer", from: 16, to: 19 }], [{ id: "w1", text: "Aye" }, { id: "w3", text: "Nope" }]);
    expect((await cuts()).map((r) => r.name)).toEqual(["The best bit", "Closer"]);
    expect(await cutNamed("The best bit")).toEqual(mine);
    expect((await words()).words.map((w) => w.text)).toEqual(["so", "Aye", "said", "Noah", "later"]);
    expect((await camera()).filter((k) => k.t < 16)).toEqual(framed);
  });

  it("frames what the clip gains when its edges move, and lets go of what it loses", async () => {
    const { id } = await cutNamed("The best bit");
    await hand("POST", `cuts/ranges/${id}/edges`, { from: 10, to: 15.5 });
    const at = async (t: number) => (await camera()).filter((k) => k.t <= t).at(-1);
    expect((await at(9.5))?.crop?.x ?? 0.342).toBeCloseTo(0.342, 2);
    expect((await at(12))?.crop?.x).toBeCloseTo(0.1, 2);
    // It follows who speaks there too, framed as the rest of it is.
    expect((await at(15.2))?.crop?.x).toBeCloseTo(0.1, 2);
    expect((await at(15.8))?.crop?.x ?? 0.342).toBeCloseTo(0.342, 2);
  });

  it("says so when there is no more picture that way", async () => {
    const { id } = await cutNamed("The best bit");
    await hand("POST", `cuts/ranges/${id}/frame`, { by: 1 });
    const r = await b.call("POST", `/api/compositions/${show}/cuts/ranges/${id}/frame`, { by: 0.05 });
    expect(r.statusCode).toBe(409);
    expect(r.body).toContain("can't go further right");
  });
});

describe("framing a recording nobody prepared (790)", { timeout: 60_000 }, () => {
  it.each([["wide", "160x90", 200], ["upright", "90x160", 409]])("%s: moves only when there is more picture beside it", async (name, size, status) => {
    const file = path.join(await mkdtemp(path.join(tmpdir(), "homestudio-framing-")), `${name}.mp4`);
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `testsrc=size=${size}:rate=10:duration=4`, "-pix_fmt", "yuv420p", file]);
    expect((await b.call("POST", `/api/library/recordings?folder=plain&name=${name}.mp4`, await readFile(file))).statusCode).toBeLessThan(300);
    await b.call("POST", "/api/compositions", { name, shots: [], width: 90, height: 160 });
    const put = await b.call("POST", `/api/compositions/${name}/recordings`, { recording: `plain/${name}.mp4` });
    expect(put.statusCode, put.body).toBeLessThan(300);
    const { range } = (await b.call("POST", `/api/compositions/${name}/cuts/ranges`, { name: "bit", from: 1, to: 3 })).json() as CutRangeAnswer;
    expect((await b.call("POST", `/api/compositions/${name}/cuts/ranges/${range!.id}/frame`, { by: 0.05 })).statusCode).toBe(status);
  });
});

describe("which clip a run found is one changed by hand (790)", () => {
  const cut = (id: string, from: number, to: number, run: string, item: string, more: Partial<CutRange> = {}): CutRange => ({ id, name: id, from, to, state: "proposed", madeBy: { by: "run", at: "2026-12-24T00:00:00.000Z", run, item, workflow: "find-moments" }, ...more });
  const byHand = { edited: { by: "person", at: "2026-12-24T00:00:00.000Z" } } as const;

  it("is the one sharing half of the shorter one, whatever its place in the list", () => {
    const ranges = [cut("mine", 10, 20, "r1", "cut@a", byHand)];
    expect(mark(ranges, cut("same", 14, 24, "r2", "cut@b"))).toEqual({ replaced: [], kept: "mine" });
    expect(mark(ranges, cut("next", 18, 30, "r2", "cut@c"))).toEqual({ replaced: [] });
    expect(mark(ranges, cut("elsewhere", 40, 50, "r2", "cut@a"))).toEqual({ replaced: [] });
    expect(ranges.map((r) => r.id)).toEqual(["mine", "next", "elsewhere"]);
  });

  it("is left out of what another clip's camera may change", () => {
    const span = { from: 10, to: 20 };
    expect(unkept([cut("mine", 12, 14, "r1", "cut@a", byHand)], "me", span)).toEqual([{ from: 10, to: 12 }, { from: 14, to: 20 }]);
    expect(unkept([cut("no", 12, 14, "r1", "cut@a", { ...byHand, state: "rejected" })], "me", span)).toEqual([span]);
  });
});
