import { execFileSync } from "node:child_process";
import { mkdir, readFile, readdir, rm } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FolderBindingAnswer, Workflow, WorkflowRun } from "@homestudio/contract/api";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine, type EngineOptions } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

/**
 * A library folder bound to a workflow (workflows map, ticket 271), on a throwaway store: a new file in the folder starts
 * one run of the workflow with it as input; a folder bound to a prep, or to none, preps as before and starts none; prepping the
 * file again starts no run; a workflow that isn't saved can't be bound, and one deleted after is said and the file is prepped
 * with the default. Needs ffmpeg on PATH.
 */

let engine: Engine;
let store: string;
let media: string;
let heard: string[];

beforeAll(async () => {
  media = path.join(path.dirname(await makeStore()), "media");
  await mkdir(media, { recursive: true });
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "anoisesrc=d=2:c=pink:a=0.5", "-ac", "1", path.join(media, "voice.wav")]);
});

beforeEach(async () => {
  heard = [];
  const made = await makeProducer();
  store = await makeStore();
  const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "ffmpeg" });
  const fake = new FakeProducer({ active: 0, peak: 0, log: [] }, "t");
  const transcriber: EngineOptions["transcriber"] = async (audio) => {
    heard.push(path.basename(audio));
    return { model: "parakeet-tdt-0.6b-v3", words: [] };
  };
  engine = await createEngine({ config, adapters: { fake: { create: () => fake } }, commitOf: async () => null, transcriber, agent: { model: "test", run: async () => ({ ok: false, error: "no Claude in a test" }), resumeCommand: () => "" } });
});

afterEach(async () => {
  await engine.close();
});

const call = (method: "GET" | "PUT" | "POST", url: string, payload?: unknown) => engine.app.inject({ method, url, ...(payload === undefined ? {} : { payload: payload as object }) });
const drop = async (folder: string, name = "voice.wav") =>
  engine.app.inject({ method: "POST", url: `/api/library/recordings?folder=${folder}&name=${name}`, payload: await readFile(path.join(media, "voice.wav")), headers: { "content-type": "application/octet-stream" } });
const workflow: Omit<Workflow, "id"> = { name: "Comedian set", inputs: { recording: "recording" }, nodes: [{ id: "prep", node: "prep" }] };
const runs = async () => {
  const files = (await readdir(path.join(store, "workflow-runs")).catch(() => [])).filter((f) => f.endsWith(".json"));
  return Promise.all(files.map(async (f) => JSON.parse(await readFile(path.join(store, "workflow-runs", f), "utf8")) as WorkflowRun));
};
const bind = (folder: string, prep: string | null) => call("PUT", `/api/library/folders/${folder}/prep-binding`, { prep });

describe("a folder bound to a workflow", () => {
  it("starts one run per new file with it as input, and a re-prep starts none", async () => {
    expect((await call("PUT", "/api/workflows/comedian-set", workflow)).statusCode).toBe(200);
    const bound = await bind("inbox", "workflow:comedian-set");
    expect(bound.json()).toMatchObject({ folder: "inbox", prep: "workflow:comedian-set", bound: true, waiting: [] } satisfies Partial<FolderBindingAnswer>);

    expect((await drop("inbox")).statusCode).toBe(201);
    const started = await runs();
    expect(started).toHaveLength(1);
    expect(started[0]).toMatchObject({ workflow: "comedian-set", input: { recording: { kind: "recording", id: "inbox/voice.wav" } } });

    // Prepping it again, by hand, with the default, runs no workflow.
    expect((await call("POST", "/api/library/recordings/inbox/voice.wav/prep", { force: true })).statusCode).toBeLessThan(300);
    expect((await call("POST", "/api/library/folders/inbox/prep", { all: true })).statusCode).toBeLessThan(300);
    expect(await runs()).toHaveLength(1);

    // A second file is a second run; the first is not run again.
    await drop("inbox", "second.wav");
    expect((await runs()).map((r) => (r.input.recording as { id: string }).id).sort()).toEqual(["inbox/second.wav", "inbox/voice.wav"]);
  });

  it("starts the built-in Comedian set, bound without a saved copy", async () => {
    // Its prep recipe is the owner's, saved in his store: this store saves its own.
    expect((await call("PUT", "/api/preps/standup-set", { id: "standup-set", name: "Standup set", steps: [{ id: "bits", capability: "sections" }] })).statusCode).toBe(200);
    expect((await bind("inbox", "workflow:comedian-set")).json()).toMatchObject({ prep: "workflow:comedian-set", bound: true });
    expect((await drop("inbox")).statusCode).toBe(201);
    expect((await runs()).map((r) => r.workflow)).toEqual(["comedian-set"]);
  });

  it("leaves a folder bound to a prep, or to none, prepping as before", async () => {
    await call("PUT", "/api/workflows/comedian-set", workflow);
    await bind("inbox", "workflow:comedian-set");
    expect((await bind("devlog", "default")).json()).toMatchObject({ prep: "default", bound: true });
    await drop("devlog");
    await drop("plain");
    expect(await runs()).toHaveLength(0);
    // Both were prepped by the engine, not by a run: their voices were heard.
    for (let i = 0; i < 200 && heard.length < 2; i++) await new Promise((r) => setTimeout(r, 25));
    expect(heard).toHaveLength(2);
    // Taking the binding off puts the folder back to default, still a prep.
    expect((await bind("inbox", null)).json()).toMatchObject({ prep: "default", bound: false });
    await drop("inbox");
    expect(await runs()).toHaveLength(0);
  });

  it("refuses a workflow that isn't saved, and preps with the default one that was deleted", async () => {
    expect((await bind("inbox", "workflow:nope")).json()).toMatchObject({ error: "not_found", message: 'No workflow "nope".' });
    await call("PUT", "/api/workflows/gone", workflow);
    await bind("inbox", "workflow:gone");
    await rm(path.join(store, "workflows", "gone.json"));
    expect((await drop("inbox")).statusCode).toBe(201);
    expect(await runs()).toHaveLength(0);
    // The default prep ran on it: its voice was heard.
    for (let i = 0; i < 200 && heard.length === 0; i++) await new Promise((r) => setTimeout(r, 25));
    expect(heard).toHaveLength(1);
  });
});
