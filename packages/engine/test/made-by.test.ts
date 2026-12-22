import { readFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { BrandKit, CompositionDetail, Workflow } from "@homestudio/contract/api";
import { resolveConfig } from "../src/config";
import { editingOf, madeByOfEdit, RUN_HEADER, runHeader, runOfHeader } from "../src/made-by";
import { TOOL_HEADER } from "../src/operations";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore, UNITY } from "./fixtures";

/**
 * What made what (gig-stress-test 352): one MadeBy taken once per request from its headers (none: the person on a page; the
 * tool header: Claude by that tool; with the run header: a run's item), kept in the records things already have.
 */

let engine: Engine;
let store: string;

beforeAll(async () => {
  const { project } = await makeProducer();
  store = await makeStore();
  const fake = new FakeProducer({ active: 0, peak: 0, log: [] }, "t");
  const config = resolveConfig({ port: 80, store, producers: [{ id: "t", name: "Test", adapter: "fake", path: project }] }, project, { HOMESTUDIO_FFMPEG: "homestudio-no-such-ffmpeg" });
  engine = await createEngine({ config, adapters: { ...UNITY, fake: { create: () => fake } } });
});

afterAll(() => engine.close());

const RUN = { run: "20261101-120000-gig-abcd", item: "cut@bit:bits-12", node: "cut-bits@2.0.0", workflow: "gig", promptHash: "a1b2c3" };
const as = (who: "person" | "claude" | "run", tool = "create_composition"): Record<string, string> =>
  who === "person" ? {} : who === "claude" ? { [TOOL_HEADER]: tool } : { [TOOL_HEADER]: tool, [RUN_HEADER]: runHeader(RUN) };
const create = (name: string, who: "person" | "claude" | "run") =>
  engine.app.inject({ method: "POST", url: "/api/compositions", headers: as(who), payload: { name, shots: [], width: 1080, height: 1920 } });
const detail = async (name: string) => (await engine.app.inject({ method: "GET", url: `/api/compositions/${name}` })).json() as CompositionDetail;
const firstLine = async (name: string) => JSON.parse((await readFile(path.join(store, "compositions", name, "edits.jsonl"), "utf8")).split("\n")[0]!) as Record<string, unknown>;

describe("who a request is by", () => {
  it("reads the tool and run headers, and nothing else as the person", () => {
    expect(editingOf({})).toEqual({ by: "studio" });
    expect(editingOf({ [TOOL_HEADER]: "add_cut" })).toEqual({ by: "agent", tool: "add_cut" });
    expect(editingOf({ [TOOL_HEADER]: "add_cut", [RUN_HEADER]: runHeader(RUN) })).toEqual({ by: "run", tool: "add_cut", ...RUN });
    // A run header alone, or one that isn't a run's, makes no run.
    expect(editingOf({ [RUN_HEADER]: runHeader(RUN) })).toEqual({ by: "studio" });
    expect(runOfHeader("not json")).toBeNull();
    expect(runOfHeader(runHeader({ item: "x" }))).toBeNull();
  });

  it("reads an edit-log line as a MadeBy, in the log's own words", () => {
    expect(madeByOfEdit({ at: "t", by: "studio" })).toEqual({ by: "person", at: "t" });
    expect(madeByOfEdit({ at: "t", by: "agent", tool: "set_cue" })).toEqual({ by: "claude", at: "t", tool: "set_cue" });
    expect(madeByOfEdit({ at: "t", by: "claude", tool: "set_cue", turn: 3 })).toEqual({ by: "claude", at: "t", tool: "set_cue", turn: 3 });
    expect(madeByOfEdit({ at: "t", by: "run", tool: "add_cut", run: "r", item: "i", node: "n@1" })).toEqual({ by: "run", at: "t", tool: "add_cut", run: "r", item: "i", node: "n@1" });
    expect(madeByOfEdit({ at: "t", by: "outside" })).toEqual({ by: "outside", at: "t" });
  });
});

describe("a composition's Made by", () => {
  it("is its log's first line: the person, Claude by a tool, or a run's item with its node and prompt", async () => {
    for (const [name, who] of [["by-person", "person"], ["by-claude", "claude"], ["by-run", "run"]] as const) expect((await create(name, who)).statusCode).toBe(201);
    expect((await detail("by-person")).madeBy).toMatchObject({ by: "person" });
    expect((await detail("by-claude")).madeBy).toMatchObject({ by: "claude", tool: "create_composition" });
    expect((await detail("by-run")).madeBy).toMatchObject({ by: "run", tool: "create_composition", run: RUN.run, item: RUN.item, node: RUN.node, promptHash: RUN.promptHash });
    // The log keeps its own words, and the run's item beside them.
    expect(await firstLine("by-run")).toMatchObject({ by: "run", tool: "create_composition", run: RUN.run, item: RUN.item, node: RUN.node });
    expect(await firstLine("by-person")).toMatchObject({ by: "studio" });
    expect(await firstLine("by-person")).not.toHaveProperty("run");
  });

  it("keeps the first maker after a later edit by someone else", async () => {
    await engine.app.inject({ method: "PATCH", url: "/api/compositions/by-person", headers: as("claude", "set_about"), payload: { title: "Retitled" } });
    expect((await detail("by-person")).madeBy).toMatchObject({ by: "person" });
  });
});

describe("the records that keep what made them", () => {
  it("a brand kit: what last wrote it", async () => {
    const kit = { name: "Night Owls", colours: { background: "#F07B83", title: "#FFE51A", shadow: "#E9418C", text: "#FFFFFF" }, fonts: { display: "Lilita One" } };
    const made = await engine.app.inject({ method: "PUT", url: "/api/brands/night-owls", headers: as("claude", "save_brand"), payload: kit });
    expect(made.statusCode, made.body).toBe(201);
    expect((made.json() as BrandKit).madeBy).toMatchObject({ by: "claude", tool: "save_brand" });
    await engine.app.inject({ method: "PUT", url: "/api/brands/night-owls", payload: kit });
    expect(((await engine.app.inject({ method: "GET", url: "/api/brands/night-owls" })).json() as BrandKit).madeBy).toMatchObject({ by: "person" });
  });

  it("a saved workflow: what saved it, and the workflow it was first a copy of, kept by later saves", async () => {
    const builtin = (await engine.app.inject({ method: "GET", url: "/api/workflows/comedian-set" })).json() as Workflow;
    const copy = await engine.app.inject({ method: "PUT", url: "/api/workflows/comedian-set-copy", payload: { ...builtin, id: "comedian-set-copy", name: "Comedian set copy", copiedFrom: { id: "comedian-set" } } });
    expect(copy.statusCode, copy.body).toBe(200);
    const saved = copy.json() as Workflow;
    expect(saved.madeBy).toMatchObject({ by: "person" });
    expect(saved.copiedFrom).toMatchObject({ id: "comedian-set", workflowHash: expect.stringMatching(/^[0-9a-f]{64}$/) });
    const again = (await engine.app.inject({ method: "PUT", url: "/api/workflows/comedian-set-copy", headers: as("claude", "save_workflow"), payload: { name: "Renamed", nodes: saved.nodes, inputs: saved.inputs } })).json() as Workflow;
    expect(again.madeBy).toMatchObject({ by: "claude", tool: "save_workflow" });
    expect(again.copiedFrom).toEqual(saved.copiedFrom);
    // A workflow saved new is a copy of nothing.
    expect(((await engine.app.inject({ method: "PUT", url: "/api/workflows/mine", payload: { name: "Mine", nodes: saved.nodes, inputs: saved.inputs } })).json() as Workflow).copiedFrom).toBeUndefined();
  });

  it("a folder's binding: what last set its project", async () => {
    const set = await engine.app.inject({ method: "PUT", url: "/api/library/folders/sets/project", headers: as("claude", "set_folder_project"), payload: { project: "Night Owls" } });
    expect(set.statusCode, set.body).toBe(200);
    expect(set.json()).toMatchObject({ project: "Night Owls", madeBy: { by: "claude", tool: "set_folder_project" } });
  });
});
