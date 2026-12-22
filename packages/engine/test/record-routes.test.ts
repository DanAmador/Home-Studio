import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Recorder, RecordOutcome, RecordProgress, RecordRequest } from "@homestudio/contract";
import type { ProducerSummary, RecordRun } from "@homestudio/contract/api";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer, gate } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

/** Fastify's `inject` sends `host: localhost:80`. */
const INJECT_PORT = 80;

/** A recorder a test plays: it says what it's told to, and answers when the test lets it. */
class FakeRecorder implements Recorder {
  requests: RecordRequest[] = [];
  say: (p: RecordProgress) => void = () => undefined;
  signal: AbortSignal | undefined;
  ending = gate<RecordOutcome>();

  record(request: RecordRequest, onProgress?: (p: RecordProgress) => void, signal?: AbortSignal): Promise<RecordOutcome> {
    this.requests.push(request);
    this.say = (p) => onProgress?.(p);
    this.signal = signal;
    signal?.addEventListener("abort", () => this.ending.release({ state: "cancelled", message: "Cancelled: nothing was kept." }));
    return this.ending.opened;
  }
}

let engine: Engine;
let fake: FakeProducer;
let plain: FakeProducer;
let recorder: FakeRecorder;
let describes = 0;

beforeEach(async () => {
  const made = await makeProducer();
  const config = resolveConfig(
    {
      port: INJECT_PORT,
      store: await makeStore(),
      producers: [
        { id: "web", adapter: "fake", path: made.project, shotsDir: made.shots },
        { id: "plain", adapter: "fake", path: made.project, shotsDir: made.shots },
      ],
    },
    made.project,
    { HOMESTUDIO_FFMPEG: "homestudio-no-such-ffmpeg" },
  );
  recorder = new FakeRecorder();
  describes = 0;
  fake = Object.assign(new FakeProducer({ active: 0, peak: 0, log: [] }, "web"), { recorder: () => recorder });
  fake.describe = async () => ({ contract: 1, producer: "web", commit: null, recipes: [{ name: `r${++describes}`, about: "", needs: { ui: false, stage: null }, parameters: [] }], valueTypes: [] }) as never;
  plain = new FakeProducer({ active: 0, peak: 0, log: [] }, "plain");
  engine = await createEngine({ config, adapters: { fake: { create: (p) => (p.id === "web" ? fake : plain) } }, commitOf: async () => "c0ffee" });
});

afterEach(async () => {
  await engine.close();
});

const call = (method: "GET" | "POST", url: string, payload?: unknown) => engine.app.inject({ method, url, payload: payload as never });
const session = async () => (await call("GET", "/api/producers/web/record")).json() as RecordRun | null;

describe("record, through the API (HomeStudio#95)", () => {
  it("says which producers offer Record", async () => {
    const producers = (await call("GET", "/api/producers")).json() as ProducerSummary[];
    expect(producers.map((p) => [p.id, p.record])).toEqual([["web", true], ["plain", false]]);
  });

  it("starts a recording in the producer's recorder, follows its clips and moments, and ends with the recipe it wrote, which the next describe lists", async () => {
    expect((await call("GET", "/api/recipes?producer=web")).json().recipes[0].name).toBe("r1");
    const started = await call("POST", "/api/producers/web/record", { name: "say-hello", about: "Says hello.", script: "quick" });
    expect(started.statusCode).toBe(202);
    expect(started.json()).toMatchObject({ producer: "web", name: "say-hello", about: "Says hello.", state: "recording", open: false, clips: [], moments: [], outcome: null });
    await vi.waitFor(() => expect(recorder.requests).toEqual([{ name: "say-hello", about: "Says hello.", script: "quick" }]));

    recorder.say({ type: "recording" });
    recorder.say({ type: "clip", clip: "clip-1" });
    expect(await session()).toMatchObject({ open: true, clips: [{ name: "clip-1", title: null, recording: true }] });
    recorder.say({ type: "moment", name: "hello" });
    recorder.say({ type: "stopped", clip: "clip-1", title: "Say hello" });
    recorder.ending.release({ state: "done", performance: "videos/say-hello/say-hello.recording.json", recipe: "say-hello", clips: 1 });

    await vi.waitFor(async () => expect((await session())?.state).toBe("done"));
    expect(await session()).toMatchObject({ clips: [{ name: "clip-1", title: "Say hello", recording: false }], moments: ["hello"], outcome: { state: "done", recipe: "say-hello" } });
    expect((await session())?.endedAt).toEqual(expect.any(String));
    // The producer's recipes are asked again, not answered from memory.
    expect((await call("GET", "/api/recipes?producer=web")).json().recipes[0].name).toBe("r2");
  });

  it("is the MCP tool `record`, with `record_status` following its run, answering what the routes answer", async () => {
    const tools = new Map(engine.operations.tools(true).map((t) => [t.name, t]));
    const run = async (name: string, args: Record<string, unknown>) => tools.get(name)!.call(args, `localhost:${INJECT_PORT}`);
    expect(tools.get("record")!.readOnly).toBe(false);
    expect(tools.get("record_status")!.readOnly).toBe(true);
    expect(await run("record_status", { id: "web" })).toEqual({ status: 200, body: null });

    const start = { place: "product" };
    const started = await run("record", { id: "web", name: "by-agent", about: "Played by an agent.", script: "quick", headless: true, start, parameters: { sample: "airscrew" } });
    expect(started.status).toBe(202);
    expect(started.body).toMatchObject({ producer: "web", name: "by-agent", state: "recording" });
    await vi.waitFor(() => expect(recorder.requests).toEqual([{ name: "by-agent", about: "Played by an agent.", script: "quick", headless: true, start, parameters: { sample: "airscrew" } }]));
    expect((await run("record", { id: "web", name: "second" })).status).toBe(409);

    recorder.ending.release({ state: "done", performance: "videos/by-agent/by-agent.recording.json", recipe: "by-agent", clips: 1 });
    await vi.waitFor(async () => expect((await run("record_status", { id: "web" })).body).toMatchObject({ state: "done", outcome: { state: "done", recipe: "by-agent" } }));
    expect((await run("record", { id: "nope", name: "x" })).status).toBe(404);
  });

  it("hands the recorder where the recording starts and the fixture's parameters, as they were sent", async () => {
    const start = { place: "product", params: { tab: "versions" } };
    const started = await call("POST", "/api/producers/web/record", { name: "from-a-place", start, parameters: { sample: "airscrew" } });
    expect(started.statusCode).toBe(202);
    await vi.waitFor(() => expect(recorder.requests).toEqual([{ name: "from-a-place", start, parameters: { sample: "airscrew" } }]));
  });

  it("refuses a start that names no place, and leaves out what a start doesn't hold", async () => {
    expect((await call("POST", "/api/producers/web/record", { name: "nowhere", start: { params: {} } })).statusCode).toBe(400);
    expect(recorder.requests).toEqual([]);
    expect((await call("POST", "/api/producers/web/record", { name: "somewhere", start: { place: "product", where: "x" } })).statusCode).toBe(202);
    await vi.waitFor(() => expect(recorder.requests).toEqual([{ name: "somewhere", start: { place: "product" } }]));
  });

  it("records one at a time per producer, and cancels the one recording", async () => {
    await call("POST", "/api/producers/web/record", { name: "first" });
    await vi.waitFor(() => expect(recorder.requests).toHaveLength(1));
    const second = await call("POST", "/api/producers/web/record", { name: "second" });
    expect(second.statusCode).toBe(409);
    expect(second.json().message).toBe("web is recording already: one recording at a time.");

    const cancelled = await call("POST", "/api/producers/web/record/cancel");
    expect(cancelled.statusCode).toBe(200);
    expect(cancelled.json()).toMatchObject({ cancelling: true });
    await vi.waitFor(async () => expect(await session()).toMatchObject({ state: "cancelled", outcome: { state: "cancelled" } }));
    expect(recorder.signal?.aborted).toBe(true);
    expect((await call("POST", "/api/producers/web/record/cancel")).statusCode).toBe(409);
  });

  it("refuses a producer with no recorder, an unknown one, and a name that can't be a recipe's", async () => {
    expect((await call("POST", "/api/producers/plain/record", { name: "x" })).json()).toMatchObject({ error: "not_found", message: "plain has no recorder." });
    expect((await call("POST", "/api/producers/nope/record", { name: "x" })).statusCode).toBe(404);
    expect((await call("POST", "/api/producers/web/record", { name: "Say Hello" })).statusCode).toBe(400);
    expect(await session()).toBeNull();
  });

  it("ends a recording the recorder failed, saying why", async () => {
    await call("POST", "/api/producers/web/record", { name: "broken" });
    await vi.waitFor(() => expect(recorder.requests).toHaveLength(1));
    recorder.ending.release({ state: "failed", message: "The recorder failed: no window." });
    await vi.waitFor(async () => expect(await session()).toMatchObject({ state: "failed", outcome: { message: "The recorder failed: no window." } }));
  });
});
