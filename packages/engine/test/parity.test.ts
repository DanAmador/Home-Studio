import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CompositionDetail, CompositionHistory, ExportsView, WorkflowRunListing } from "@homestudio/contract/api";
import { resolveConfig } from "../src/config";
import { NO_TOOL, parityGaps } from "../src/parity";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore, UNITY } from "./fixtures";

/**
 * Everything a person can do, Claude can do (gig-stress-test 352): every write route has its tool, or a reason in parity.ts
 * it stays the owner's; and the tools added for the gaps call their routes, what they make saying Claude made it.
 */

let engine: Engine;

beforeAll(async () => {
  const { project } = await makeProducer();
  const store = await makeStore();
  const fake = new FakeProducer({ active: 0, peak: 0, log: [] }, "t");
  const config = resolveConfig({ port: 80, store, producers: [{ id: "t", name: "Test", adapter: "fake", path: project }] }, project, { HOMESTUDIO_FFMPEG: "homestudio-no-such-ffmpeg" });
  engine = await createEngine({ config, adapters: { ...UNITY, fake: { create: () => fake } } });
  await engine.app.ready();
});

afterAll(() => engine.close());

const tool = (name: string) => {
  const found = engine.operations.tools(true).find((t) => t.name === name);
  if (!found) throw new Error(`No tool ${name}`);
  return found;
};
const call = async <T>(name: string, args: Record<string, unknown>) => {
  const { status, body } = await tool(name).call(args, "localhost:80");
  expect(status, JSON.stringify(body)).toBeLessThan(300);
  return body as T;
};

describe("parity", () => {
  it("every write route has its tool, or a reason in parity.ts; no reason names a route that has one", () => {
    expect(parityGaps(engine.operations.routes())).toEqual({ untooled: [], stale: [] });
    // Each reason is words, not a placeholder.
    for (const [route, why] of Object.entries(NO_TOOL)) expect(why.length, route).toBeGreaterThan(20);
  });

  it("serves the tools the gaps needed, the reads among them read-only", () => {
    const names = engine.operations.tools(true).map((t) => t.name);
    const added = [
      "history", "exports", "runs", "set_about", "copy_cue_element", "set_element_times", "transcribe", "remove_format", "remove_cue", "copy_composition",
      "bring_recording", "bring_folder", "move_recording", "save_prep", "bind_folder", "edit_tracks", "undo_track_edit", "redo_track_edit",
      "make_scene_recipe", "refilm_footage", "use_footage_film", "use_newer_footage", "choose_linked_footage", "add_block", "apply_component",
      "save_formula", "apply_formula", "reopen_comment", "restore_cut", "render_again", "retry_render", "cancel_render", "cancel_film", "cancel_recording",
    ];
    expect(added.filter((n) => !names.includes(n))).toEqual([]);
    const reads = engine.operations.tools(false).map((t) => t.name);
    expect(["history", "exports", "runs"].filter((n) => !reads.includes(n))).toEqual([]);
    expect(reads).not.toContain("set_about");
    expect(tool("remove_format").annotations.destructiveHint).toBe(true);
  });
});

describe("the gap tools", () => {
  it("set_about retitles as Claude, and history reads each line with what made it", async () => {
    const made = await engine.app.inject({ method: "POST", url: "/api/compositions", payload: { name: "parity", shots: [], width: 1080, height: 1920 } });
    expect(made.statusCode, made.body).toBe(201);
    const about = await call<CompositionDetail>("set_about", { name: "parity", title: "Retitled by Claude" });
    expect(about.title).toBe("Retitled by Claude");
    const history = await call<CompositionHistory>("history", { name: "parity" });
    expect(history.total).toBe(2);
    expect(history.entries.map((e) => e.madeBy.by)).toEqual(["person", "claude"]);
    expect(history.entries[1]!.madeBy).toMatchObject({ tool: "set_about" });
    expect((await call<CompositionHistory>("history", { name: "parity", limit: 1 })).entries).toHaveLength(1);
    expect((await tool("history").call({ name: "no-such" }, "localhost:80")).status).toBe(404);
  });

  it("exports and runs read what the Exports and Runs pages list", async () => {
    expect((await call<ExportsView>("exports", {})).exports).toEqual([]);
    expect((await call<ExportsView>("exports", { run: "20261101-000000-nothing" })).total).toBe(0);
    expect(Object.keys(tool("exports").inputSchema.shape)).toContain("run");
    expect(await call<WorkflowRunListing[]>("runs", {})).toEqual([]);
  });

  it("move_recording takes the new folder as `to`, apart from the path's", () => {
    const shape = tool("move_recording").inputSchema.shape;
    expect(Object.keys(shape).sort()).toEqual(["file", "folder", "name", "to"]);
  });
});
