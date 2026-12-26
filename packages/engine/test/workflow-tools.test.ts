import { execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { ResponseMessage } from "@modelcontextprotocol/sdk/shared/responseMessage.js";
import type { FetchLike } from "@modelcontextprotocol/sdk/shared/transport.js";
import { type CallToolResult, CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import type { ExportsView, JobsView, Recording, Workflow, WorkflowPlan, WorkflowRun } from "@homestudio/contract/api";
import type { Pose, PoseReader } from "../src/carousel/frames";
import type { SlideSnapper } from "../src/carousel/index";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import { RUN_WORDS } from "../src/workflows/routes";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";
import { bytesOf } from "./tracks-fixtures";

/**
 * Claude's workflow tools (workflows map, ticket 267) over MCP on a throwaway store: a two-node workflow written and
 * refused when its edge is bad, a plan that answers the fan-out, and a run started at the carousel node that runs that node
 * alone on a short (a fake snapshotter and pose reader as carousel.test.ts has; ffmpeg is real). Needs ffmpeg and ffprobe on PATH.
 */

const REC = "devlog/set.mp4";
const SECONDS = 28;
const WORDS = ["Alpha", "Bravo", "Charlie", "Delta", "Echo", "Foxtrot", "Golf", "Hotel", "India", "Juliet"].flatMap((line, g) =>
  ["says", "the", line].map((text, k) => ({ id: `w${g * 3 + k}`, text, start: 1 + g * 2.4 + k * 0.3, end: 1 + g * 2.4 + k * 0.3 + 0.25, confidence: null })),
);

let engine: Engine;
let store: string;
let compose: Client;
let reads: Client;

const injectFetch: FetchLike = async (url, init) => {
  const res = await engine.app.inject({ method: (init?.method ?? "GET") as "GET" | "POST" | "DELETE", url: new URL(url).pathname, headers: Object.fromEntries(new Headers(init?.headers).entries()), payload: init?.body as string | undefined });
  const headers = new Headers();
  for (const [name, value] of Object.entries(res.headers)) if (value !== undefined) headers.set(name, String(value));
  return new Response(res.statusCode === 204 ? null : res.rawPayload, { status: res.statusCode, headers });
};
const connect = async (url: string): Promise<Client> => {
  const c = new Client({ name: "test", version: "0" });
  await c.connect(new StreamableHTTPClientTransport(new URL(url), { fetch: injectFetch }));
  return c;
};
/** A tool called as Claude calls it, its JSON answer. */
async function tool(client: Client, name: string, args: Record<string, unknown> = {}) {
  const result = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
  return { isError: result.isError ?? false, json: JSON.parse(result.content[0]!.text) };
}
const call = (method: "GET" | "POST" | "PATCH", url: string, payload?: unknown) => engine.app.inject({ method, url, payload: payload as never });
const ok = async <T>(method: "GET" | "POST" | "PATCH", url: string, payload?: unknown): Promise<T> => {
  const res = await call(method, url, payload);
  expect(res.statusCode, res.body).toBeLessThan(300);
  return res.json() as T;
};

beforeAll(async () => {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), "homestudio-workflow-tools-")));
  const media = path.join(dir, "set.mp4");
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `testsrc=size=640x360:rate=30:duration=${SECONDS}`, "-f", "lavfi", "-i", `sine=frequency=330:duration=${SECONDS}`, "-pix_fmt", "yuv420p", "-shortest", media]);
  const jpeg = path.join(dir, "slide.jpg");
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=1080x1350", "-frames:v", "1", "-q:v", "2", jpeg]);
  const snap: SlideSnapper = async (_folder, count, out) => {
    for (let n = 1; n <= count; n++) await copyFile(jpeg, path.join(out, `slide-${String(n).padStart(2, "0")}.jpg`));
  };
  const pose: PoseReader = async (_video, times) =>
    times.map((t): Pose => ({ t, pose: { neck: [320, 120, 1], nose: [320, 80, 1], leftShoulder: [280, 130, 1], rightShoulder: [360, 130, 1], leftElbow: [260, 180, 1], rightElbow: [380, 180, 1], leftWrist: [250 + 40 * Math.sin(t * 7), 220, 1], rightWrist: [390, 230, 1] }, open: 0.25 + 0.05 * Math.sin(t * 3), quality: 0.2, face: [290, 60, 60, 60] }));
  const made = await makeProducer();
  store = await makeStore();
  const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "ffmpeg" });
  engine = await createEngine({ config, adapters: { fake: { create: () => new FakeProducer({ active: 0, peak: 0, log: [] }, "t") } }, commitOf: async () => null, transcriber: async () => ({ model: "parakeet-tdt-0.6b-v3", words: WORDS }), carousel: { snap, pose } });
  compose = await connect("http://localhost:80/mcp/compose");
  reads = await connect("http://localhost:80/mcp");

  // The set dropped in and heard, its laugh written beside it, and a short of all of it with a carousel format: the owner's composition the run starts from.
  expect((await call("POST", "/api/library/recordings?folder=devlog&name=set.mp4", await readFile(media))).statusCode).toBe(201);
  for (let i = 0; ; i++) {
    const r = await ok<Recording>("GET", `/api/library/recordings/${REC}`);
    const jobs = await ok<JobsView>("GET", "/api/jobs");
    if (r.transcript.state === "done" && jobs.lanes.preps.length === 0) break;
    if (i > 800) throw new Error("The set was never heard.");
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  const meta = path.join(store, "library", "devlog", ".meta");
  await mkdir(meta, { recursive: true });
  const curve = new Array<number>(700).fill(0);
  for (let f = 575; f < 600; f++) curve[f] = 0.9;
  await writeFile(path.join(meta, "set.mp4.sounds.u8"), bytesOf([curve, new Array<number>(700).fill(0)]));
  await writeFile(path.join(meta, "set.mp4.people.json"), JSON.stringify({ fps: 30, width: 640, height: 360, parameters: {}, rows: Array.from({ length: SECONDS * 30 }, (_, frame) => ({ frame, regions: { P1: [0.25, 0.05, 0.5, 0.9] } })) }));
  const head = (id: string, kind: string, file: string, labels: string[], extra: object) => ({ id, kind, recording: REC, file, labels, made: { capability: id, module: `${id}.fake`, implementation: "fake", version: "1.0.0", params: {}, inputs: [], hash: `h-${id}`, madeAt: "2026-10-29T00:00:00.000Z" }, ...extra });
  await writeFile(path.join(meta, "set.mp4.tracks.json"), JSON.stringify({ recording: REC, seconds: SECONDS, tracks: [head("sounds", "curve", "set.mp4.sounds.u8", ["Laughter", "Applause"], { hop: 0.04, start: 0, frames: 700 }), head("regions", "regions", "set.mp4.people.json", ["P1"], { fps: 30, sampleFps: 30 })] }));
  await ok("POST", "/api/compositions", { name: "short", shots: [], width: 1080, height: 1920 });
  await ok("POST", "/api/compositions/short/recordings", { recording: REC, span: { from: 0, to: SECONDS } });
  await ok("POST", "/api/compositions/short/formats", { width: 1080, height: 1350, kind: "stills" });
});

afterAll(async () => {
  await compose?.close();
  await reads?.close();
  await engine?.close();
});

const BIT = (id: string) => ({ kind: "bit", id, data: { recording: REC, track: "bits" } });
/** A review then the carousel: two nodes, the edge `approved` only a review makes. */
const CAROUSEL_TWO = { name: "Carousel", inputs: { composition: "composition" }, nodes: [{ id: "review", node: "review", from: { composition: "composition" } }, { id: "carousel", node: "carousel", from: { approved: "review.approved" }, params: { quality: "draft" } }] };

describe("the workflow tools", () => {
  it("are on /mcp/compose, the reads on /mcp too; Continue stays the owner's", async () => {
    const all = (await compose.listTools()).tools;
    const names = all.map((t) => t.name);
    const mine = ["check_workflow", "save_workflow", "plan_run", "run_workflow", "run_status", "cancel_run"];
    expect(names).toEqual(expect.arrayContaining(mine));
    expect(names).not.toContain("continue_run");
    const readNames = (await reads.listTools()).tools.map((t) => t.name);
    expect(readNames.filter((n) => mine.includes(n)).sort()).toEqual(["check_workflow", "plan_run", "run_status"]);
    const save = all.find((t) => t.name === "save_workflow")!;
    expect(Object.keys(save.inputSchema.properties!).sort()).toEqual(["about", "copiedFrom", "defaultPreset", "form", "id", "inputs", "name", "nodes", "presets", "summary", "tag"]);
    expect(save.description).toMatch(/Edges are implied by `from`/);
    expect(all.find((t) => t.name === "run_workflow")!.description).toMatch(/"startFrom": "review".*only a person passes Review/);
  });

  it("the examples an assistant is given work as written: the run starts and waits at Review for a person (876)", async () => {
    const skill = await readFile(path.join(import.meta.dirname, "../../../skills/homestudio-runs/references/tool-examples.md"), "utf8");
    const examples = [...skill.matchAll(/```json\n([\s\S]*?)```/g)].map((m) => JSON.parse(m[1]!) as Record<string, unknown>);
    expect((await tool(compose, "save_workflow", examples.find((e) => e.id === "carousel-set" && e.nodes)!)).isError).toBe(false);
    const said = JSON.parse(RUN_WORDS.match(/e\.g\. `(\{.*?\})`\)/)![1]!) as Record<string, unknown>;
    const nothing = await tool(reads, "plan_run", { id: "carousel-set", startFrom: "review" });
    expect(nothing.json.message).toBe("input.composition: the run needs a composition.");
    // A shipped step wired to read either kind takes one of them.
    const either = await tool(reads, "plan_run", { id: "publish-approved-cuts", startFrom: "review", input: { composition: { kind: "composition", id: "short" } } });
    expect(either.json.message ?? "").not.toContain("the run needs a cut");
    for (const example of [examples.find((e) => e.id === "carousel-set" && e.startFrom)!, said]) {
      const args = JSON.parse(JSON.stringify(example).replace("my-short", "short")) as Record<string, unknown>;
      const planned = await tool(reads, "plan_run", args);
      expect(planned.isError, JSON.stringify(planned.json)).toBe(false);
      const started = await tool(compose, "run_workflow", args);
      expect(started.isError, JSON.stringify(started.json)).toBe(false);
      const id = started.json.id as string;
      await expect.poll(async () => (await ok<WorkflowRun>("GET", `/api/workflow-runs/${id}`)).items.map((i) => [i.node, i.state])).toEqual([["review", "parked"], ["carousel", "planned"]]);
      expect((await tool(compose, "cancel_run", { run: id })).isError).toBe(false);
    }
  });

  it("writes a two-node workflow, which is read back as the page reads it", async () => {
    const saved = await tool(compose, "save_workflow", { id: "carousel-two", ...CAROUSEL_TWO });
    expect(saved.isError, JSON.stringify(saved.json)).toBe(false);
    // What saved it is kept beside it (352): Claude, by this tool.
    expect(saved.json).toEqual({ id: "carousel-two", ...CAROUSEL_TWO, madeBy: expect.objectContaining({ by: "claude", tool: "save_workflow" }) });
    expect((await ok<Workflow>("GET", "/api/workflows/carousel-two")).nodes.map((n) => n.id)).toEqual(["review", "carousel"]);
    expect(JSON.parse(await readFile(path.join(store, "workflows", "carousel-two.json"), "utf8")).nodes).toHaveLength(2);
  });

  it("keeps the page's positions when a save has none", async () => {
    const layout = { review: { x: 1, y: 2 }, carousel: { x: 3, y: 4 } };
    const res = await engine.app.inject({ method: "PUT", url: "/api/workflows/carousel-two", payload: { ...CAROUSEL_TWO, layout } });
    expect(res.statusCode).toBe(200);
    expect((await tool(compose, "save_workflow", { id: "carousel-two", ...CAROUSEL_TWO })).isError).toBe(false);
    expect((await ok<Workflow>("GET", "/api/workflows/carousel-two")).layout).toEqual(layout);
  });

  it("checks a bad edge, a param out of its schema and a missing required param, each with its path, and save refuses the same", async () => {
    const bad = {
      name: "Bad",
      inputs: { approved: "approved" },
      nodes: [
        { id: "render", node: "render", from: { approved: "approved" }, params: { quality: "fast" } },
        { id: "look", node: "look", from: { composition: "render.render" } },
        { id: "carousel", node: "carousel", from: { approved: "nope.approved" }, params: { quality: "draft", colour: 1 } },
        { id: "pin", node: "clips" },
      ],
    };
    const checked = await tool(reads, "check_workflow", bad);
    expect(checked.isError).toBe(false);
    expect(checked.json).toMatchObject({
      ok: false,
      problems: [
        "nodes[0].params.quality: must be equal to one of the allowed values.",
        "nodes[1].from.composition: it takes composition, and render.render is render.",
        'nodes[2].params.colour: "carousel" has no param "colour".',
        'nodes[2].from.approved: no step "nope" above this one.',
        "nodes[3].params.recording: the node needs it.",
      ],
    });
    expect((await tool(reads, "check_workflow", CAROUSEL_TWO)).json).toMatchObject({ ok: true, problems: [] });
    const refused = await tool(compose, "save_workflow", { id: "bad", ...bad });
    expect(refused.isError).toBe(true);
    // The tool answers a refusal as its error and message, which is every problem with its path.
    expect(refused.json).toEqual({ error: "bad_request", message: (checked.json.problems as string[]).join(" ") });
    expect((await call("GET", "/api/workflows/bad")).statusCode).toBe(404);
  });

  it("plans the fan-out and the Claude calls, running nothing", async () => {
    const cuts = { name: "Cuts", inputs: { bit: "bit" }, nodes: [{ id: "cut", node: "cut-bits" }, { id: "review", node: "review", from: { cut: "cut.cut" } }] };
    expect((await tool(compose, "save_workflow", { id: "cuts", ...cuts })).isError).toBe(false);
    const planned = (await tool(reads, "plan_run", { id: "cuts", input: { bit: [BIT("b1"), BIT("b2")] } })).json as WorkflowPlan;
    expect(planned.items.map((i) => [i.id, i.state])).toEqual([["cut@bit:b1", "planned"], ["cut@bit:b2", "planned"], ["review@bit:b1", "planned"], ["review@bit:b2", "planned"]]);
    expect(planned.claude).toEqual({ calls: 0, cap: 40 });
    const refused = await tool(reads, "plan_run", { id: "cuts", input: {} });
    expect(refused.isError).toBe(true);
    expect(refused.json.message).toBe("input.bit: the run needs a bit.");
    // Nothing was run: no run is on file.
    expect((await call("GET", "/api/workflow-runs/no-run")).statusCode).toBe(404);
  });

  it("runs from the carousel node alone on an existing approved composition, and reports that one item", async () => {
    const planned = (await tool(reads, "plan_run", { id: "carousel-two", startFrom: "carousel", input: { approved: { kind: "approved", id: "short" } } })).json as WorkflowPlan;
    expect(planned.items.map((i) => i.id)).toEqual(["carousel@run"]);
    const refused = await tool(compose, "run_workflow", { id: "carousel-two", startFrom: "carousel", input: { composition: { kind: "composition", id: "short" } } });
    expect(refused.isError).toBe(true);
    expect(refused.json.message).toBe("input.approved: the run needs a approved.");

    const args = { startFrom: "carousel", input: { approved: { kind: "approved", id: "short" } } };
    const started = await tool(compose, "run_workflow", { id: "carousel-two", ...args });
    expect(started.isError).toBe(true);
    expect(started.json.message).toContain("Only a person can pass");
    let run = await ok<WorkflowRun>("POST", "/api/workflows/carousel-two/run", args);
    const id = run.id;
    for (let i = 0; run.state === "running"; i++) {
      if (i > 800) throw new Error(`The run never ended: ${JSON.stringify(run.items)}`);
      await new Promise((resolve) => setTimeout(resolve, 25));
      run = (await tool(reads, "run_status", { run: id, wait_seconds: 1 })).json as WorkflowRun;
    }
    // The tool answers short (462), the route whole; the Runs page reads the whole one.
    const brief = await tool(reads, "run_status", { run: id });
    const whole = await ok<WorkflowRun>("GET", `/api/workflow-runs/${id}`);
    const briefBytes = JSON.stringify(brief.json).length;
    expect(briefBytes).toBeLessThan(2048);
    expect(briefBytes).toBeLessThan(JSON.stringify(whole).length);
    expect(brief.json).toMatchObject({ id, state: "done", counts: { done: 1 }, failed: [], running: [] });
    expect((brief.json as { items?: unknown }).items).toBeUndefined();
    expect(whole.items).toHaveLength(1);
    const at = (brief.json as { at: string }).at;
    expect(((await tool(reads, "run_status", { run: id, since: at })).json as { changed: unknown[] }).changed).toEqual([]);
    expect(((await tool(reads, "run_status", { run: id, since: "2000-01-01" })).json as { changed: unknown[] }).changed).toHaveLength(1);
    const one = (await tool(reads, "run_status", { run: id, item: "carousel@run" })).json as { id: string; inputs?: unknown; outputs: string[] };
    expect(one).toMatchObject({ id: "carousel@run", outputs: ["stills"] });
    expect(one.inputs).toBeUndefined();
    expect((await tool(reads, "run_status", { run: id, item: "carousel@run", detail: "full" })).json).toMatchObject({ id: "carousel@run", inputs: expect.anything(), outputs: { stills: expect.anything() } });
    expect((await tool(reads, "run_status", { run: id, item: "nope" })).isError).toBe(true);
    expect(run.state).toBe("done");
    run = await ok<WorkflowRun>("GET", `/api/workflow-runs/${id}`);
    expect(run.startedFrom).toBe("carousel");
    expect(run.items.map((i) => [i.id, i.state])).toEqual([["carousel@run", "done"]]);
    const stills = run.items[0]!.outputs!.stills as { kind: string; id: string; data: { composition: string; format: string } };
    expect(stills).toMatchObject({ kind: "stills", data: { composition: "short", format: "4x5" } });
    // The slides are in Exports, and the cancel of an ended run is refused with why.
    const view = await ok<ExportsView>("GET", "/api/exports?composition=short");
    expect(view.exports.filter((e) => e.state === "done" && e.format === "4x5").map((e) => e.files!.length)).toEqual([4]);
    const cancelled = await tool(compose, "cancel_run", { run: id });
    expect(cancelled.isError).toBe(true);
    expect((await tool(reads, "run_status", { run: "no-such-run" })).isError).toBe(true);
  });

  it("hands a client that watches tasks the run's end through its task, and one without tasks today's answer (466)", async () => {
    // Its own quality, so the step is made again rather than answered from the run above's.
    const added = await tool(compose, "add_cut", { name: "short", title: "Task cut", from: 0, to: SECONDS });
    expect(added.isError).toBe(false);
    const cut = added.json.range.id;
    const workflow = { name: "Review task cut", inputs: { cut: "cut" }, nodes: [{ id: "review", node: "review", from: { cut: "cut" }, params: { already_approved: "pass" } }, CAROUSEL_TWO.nodes[1]] };
    expect((await tool(compose, "save_workflow", { id: "carousel-cut", ...workflow })).isError).toBe(false);
    const input = { cut: { kind: "cut", id: cut, data: { source: "short", approved: true } } };
    expect((await tool(compose, "set_cut_state", { name: "short", id: cut, state: "approved" })).isError).toBe(false);
    const parked = await tool(compose, "run_workflow", { id: "carousel-cut", input });
    expect(parked.json.items.find((i: { node: string }) => i.node === "review")).toMatchObject({ state: "parked", parked: "review" });
    expect((await engine.app.inject({ method: "PUT", url: `/api/compositions/short/cuts/ranges/${cut}/state`, payload: { state: "approved" } })).statusCode).toBe(200);
    const args = { id: "carousel-cut", input, overrides: { carousel: { quality: "looks" } } };
    const watcher = await connect("http://localhost:80/mcp/compose");
    try {
      // The long jobs say they take a task; the rest, run_status too, don't.
      const support = Object.fromEntries((await watcher.listTools()).tools.filter((t) => ["run_workflow", "render", "transcribe", "run_status"].includes(t.name)).map((t) => [t.name, t.execution?.taskSupport ?? "forbidden"]));
      expect(support).toEqual({ run_workflow: "optional", render: "optional", transcribe: "optional", run_status: "forbidden" });

      const seen: ResponseMessage<CallToolResult>[] = [];
      for await (const message of watcher.experimental.tasks.callToolStream({ name: "run_workflow", arguments: args })) seen.push(message as ResponseMessage<CallToolResult>);
      expect(seen[0]!.type).toBe("taskCreated");
      const taskId = (seen[0] as { task: { taskId: string } }).task.taskId;
      const last = seen.at(-1)!;
      expect(last.type, JSON.stringify(last)).toBe("result");
      // The task ends as the run's short answer, once the run has ended.
      const result = (last as { result: CallToolResult }).result;
      expect(result.isError).toBeUndefined();
      const brief = JSON.parse((result.content[0] as { text: string }).text) as { id: string; state: string };
      expect(brief).toMatchObject({ workflow: "carousel-cut", state: "done", counts: { done: 2 }, failed: [], running: [] });
      expect(JSON.stringify(brief).length).toBeLessThan(2048);
      expect((await ok<WorkflowRun>("GET", `/api/workflow-runs/${brief.id}`)).state).toBe("done");
      expect((await watcher.experimental.tasks.getTask(taskId)).status).toBe("completed");

      // A refused job ends its task failed, the route's words in its status and its result.
      const refused: ResponseMessage<CallToolResult>[] = [];
      for await (const message of watcher.experimental.tasks.callToolStream({ name: "render", arguments: { composition: "no-such-composition", quality: "draft" } })) refused.push(message as ResponseMessage<CallToolResult>);
      expect([refused[0]!.type, refused.at(-1)!.type]).toEqual(["taskCreated", "error"]);
      const failedId = (refused[0] as { task: { taskId: string } }).task.taskId;
      const failed = await watcher.experimental.tasks.getTask(failedId);
      expect(failed.status).toBe("failed");
      const words = (await call("POST", "/api/renders", { composition: "no-such-composition", quality: "draft", requestedBy: "agent" })).json() as { message: string };
      expect(failed.statusMessage).toBe(words.message);
      const answer = await watcher.experimental.tasks.getTaskResult(failedId, CallToolResultSchema);
      expect(answer.isError).toBe(true);
      expect(JSON.parse((answer.content[0] as { text: string }).text)).toMatchObject({ message: words.message });
    } finally {
      await watcher.close();
    }

    // A client that asks for no task gets today's answer: the run at once, whole, still going.
    const plain = await tool(compose, "run_workflow", args);
    expect(plain.isError).toBe(false);
    const started = plain.json as WorkflowRun;
    expect(started).toMatchObject({ id: expect.any(String), workflow: "carousel-cut", items: expect.any(Array) });
    expect((plain.json as { task?: unknown }).task).toBeUndefined();
    for (let i = 0, run = started; run.state === "running"; i++) {
      if (i > 800) throw new Error("The plain run never ended.");
      run = (await tool(reads, "run_status", { run: started.id, wait_seconds: 1 })).json as WorkflowRun;
    }
  });
});
