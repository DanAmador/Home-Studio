import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Workflow, WorkflowRun, WorkflowRunListing } from "@homestudio/contract/api";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine, type EngineOptions } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

/** A run remembers its project (482, ADR 0010): the one asked, else the first input's, else none; old runs get it on read. Needs ffmpeg on PATH. */

let engine: Engine;
let store: string;
let media: string;

beforeAll(async () => {
  media = path.join(path.dirname(await makeStore()), "media");
  await mkdir(media, { recursive: true });
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "anoisesrc=d=2:c=pink:a=0.5", "-ac", "1", path.join(media, "voice.wav")]);
});

beforeEach(async () => {
  const made = await makeProducer();
  store = await makeStore();
  const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "ffmpeg" });
  const transcriber: EngineOptions["transcriber"] = async () => ({ model: "parakeet-tdt-0.6b-v3", words: [] });
  engine = await createEngine({ config, adapters: { fake: { create: () => new FakeProducer({ active: 0, peak: 0, log: [] }, "t") } }, commitOf: async () => null, transcriber });
});
afterEach(() => engine.close());

const call = (method: "GET" | "PUT" | "POST", url: string, payload?: unknown) => engine.app.inject({ method, url, ...(payload === undefined ? {} : { payload: payload as object }) });
const listed = async (query = "") => (await call("GET", `/api/workflow-runs${query}`)).json() as WorkflowRunListing[];
const workflow: Omit<Workflow, "id"> = { name: "Check", inputs: { recording: "recording" }, nodes: [{ id: "prep", node: "prep" }] };
const recording = { kind: "recording" as const, id: "inbox/voice.wav" };

async function setup() {
  await call("PUT", "/api/workflows/check", workflow);
  await engine.app.inject({ method: "POST", url: "/api/library/recordings?folder=inbox&name=voice.wav", payload: await readFile(path.join(media, "voice.wav")), headers: { "content-type": "application/octet-stream" } });
}
const run = (body: object) => call("POST", "/api/workflows/check/run", body);

describe("a run's project", () => {
  it("is its recording's folder's project when none is asked, and lists under it", async () => {
    await setup();
    const made = (await run({ input: { recording } })).json() as WorkflowRun;
    expect(made).toMatchObject({ project: "inbox", projectFrom: "inputs" });
    expect((await listed("?project=inbox")).map((r) => r.id)).toEqual([made.id]);
    expect(await listed("?project=other")).toEqual([]);
    expect((await listed("?project=inbox"))[0]).toMatchObject({ project: "inbox", projectFrom: "inputs", inputLabel: "voice.wav" });
  });

  it("is the one asked, over the input's, and null asks for none", async () => {
    await setup();
    expect((await call("POST", "/api/projects", { name: "Film" })).statusCode).toBe(201);
    const asked = (await run({ input: { recording }, project: "Film" })).json() as WorkflowRun;
    expect(asked).toMatchObject({ project: "Film", projectFrom: "asked" });
    const loose = (await run({ input: { recording }, project: null })).json() as WorkflowRun;
    expect(loose).toMatchObject({ project: null, projectFrom: "asked" });
    expect((await listed("?project=Film")).map((r) => r.id)).toEqual([asked.id]);
    expect((await listed("?project=")).map((r) => r.id)).toEqual([loose.id]);
    expect((await listed()).length).toBe(2);
  });

  it("refuses a project nobody has, in a run and in a plan", async () => {
    await setup();
    const refused = await run({ input: { recording }, project: "Nope" });
    expect(refused.statusCode).toBe(400);
    expect(refused.json().message).toContain('no project "Nope"');
    expect((await call("POST", "/api/workflows/check/plan", { input: { recording }, project: "Nope" })).statusCode).toBe(400);
    expect(await listed()).toEqual([]);
  });

  it("is worked out on read for a run file without it, and not written back", async () => {
    await setup();
    const id = "20261031-100000-check-aaaa";
    const old: WorkflowRun = { id, workflow: "check", workflowHash: "h", nodes: [], input: { recording }, overrides: {}, claude: { cap: 10, used: 0 }, state: "done", items: [], startedAt: "2026-10-31T10:00:00Z" };
    await mkdir(path.join(store, "workflow-runs"), { recursive: true });
    const file = path.join(store, "workflow-runs", `${id}.json`);
    await writeFile(file, JSON.stringify(old));
    expect((await call("GET", `/api/workflow-runs/${id}`)).json()).toMatchObject({ project: "inbox", projectFrom: "inputs" });
    expect((await listed("?project=inbox")).map((r) => r.id)).toEqual([id]);
    expect(JSON.parse(await readFile(file, "utf8"))).not.toHaveProperty("project");
  });

  it("labels a composition's and a cut's run by name, and an empty input by nothing", async () => {
    await setup();
    await mkdir(path.join(store, "workflow-runs"), { recursive: true });
    const put = async (n: string, input: WorkflowRun["input"]) => {
      const id = `20261031-10000${n}-check-aaaa`;
      const r: WorkflowRun = { id, workflow: "check", workflowHash: "h", nodes: [], input, overrides: {}, claude: { cap: 10, used: 0 }, state: "done", items: [], startedAt: `2026-10-31T10:00:0${n}Z` };
      await writeFile(path.join(store, "workflow-runs", `${id}.json`), JSON.stringify(r));
      return id;
    };
    const a = await put("1", { composition: { kind: "composition", id: "en-kira-002" } });
    const b = await put("2", { cut: { kind: "cut", id: "cut-7" } });
    const c = await put("3", {});
    const label = async (id: string) => (await listed()).find((r) => r.id === id)!.inputLabel;
    expect([await label(a), await label(b), await label(c)]).toEqual(["en-kira-002", "cut-7", ""]);
  });

  it("tells runs of one recording apart from runs of another of the same file name, whatever else they were asked (857)", async () => {
    await setup();
    await mkdir(path.join(store, "workflow-runs"), { recursive: true });
    const seen = async (n: string, input: WorkflowRun["input"]) => {
      const r: WorkflowRun = { id: `${n}-ran`, workflow: "check", workflowHash: "h", state: "done", startedAt: "2026-11-08T10:00:00.000Z", input, overrides: {}, nodes: [], claude: { cap: 0, used: 0 }, items: [] };
      await writeFile(path.join(store, "workflow-runs", `${r.id}.json`), JSON.stringify(r));
      return (await listed()).find((one) => one.id === r.id)!.ranOn;
    };
    const show = await seen("a", { recording: { kind: "recording", id: "one/show.mp4" } });
    expect(await seen("b", { recording: { kind: "recording", id: "one/show.mp4" }, cast: { kind: "text", id: "Kira" } })).toBe(show);
    expect(await seen("c", { recording: { kind: "recording", id: "two/show.mp4" } })).not.toBe(show);
    // A try on a stretch of it never stands in for the whole.
    expect(await seen("d", { recording: { kind: "recording", id: "one/show.mp4", data: { from: 5, to: 50 } } })).not.toBe(show);
    // Without a recording the whole input counts: one composition into two languages is two runs.
    const into = (id: string) => ({ composition: { kind: "composition" as const, id: "intro" }, language: { kind: "text" as const, id } });
    expect(await seen("e", into("es"))).not.toBe(await seen("f", into("fr")));
  });
});
