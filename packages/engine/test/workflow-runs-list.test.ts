import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { WorkflowRun, WorkflowRunListing } from "@homestudio/contract/api";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

/** `GET /api/workflow-runs` (gig stress test, ticket 321) over a store with a parked run and a done one of two workflows. */

/** The runs that wait, as the route answers them: the page tests' fixture. `UPDATE_RUNS=1 pnpm --filter @homestudio/engine exec vitest run workflow-runs-list` writes it again. */
const WAITING_FIXTURE = path.join(import.meta.dirname, "../../ui/src/views/fixtures/engine-waiting-runs.json");

const run = (id: string, workflow: string, startedAt: string, items: WorkflowRun["items"], state: WorkflowRun["state"]): WorkflowRun => ({
  id,
  workflow,
  workflowHash: "h",
  nodes: [
    { id: "review", node: "review" },
    { id: "sync", node: "review-sync" },
  ],
  input: {},
  overrides: {},
  claude: { cap: 10, used: 0 },
  state,
  items,
  startedAt,
});
const item = (id: string, node: string, state: "parked" | "done", composition?: string): WorkflowRun["items"][number] => ({
  id,
  node,
  parent: null,
  key: id,
  state,
  ...(state === "parked" ? { parked: "review" as const } : {}),
  inputs: composition ? { composition: { kind: "composition", id: composition } } : {},
});

describe("the workflow runs route", () => {
  let engine: Engine;
  let write: (r: WorkflowRun) => Promise<void>;
  const list = async (query = "") => (await engine.app.inject({ method: "GET", url: `/api/workflow-runs${query}` })).json() as WorkflowRunListing[];

  beforeAll(async () => {
    const made = await makeProducer();
    const store = await makeStore();
    const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, {});
    engine = await createEngine({ config, adapters: { fake: { create: () => new FakeProducer({ active: 0, peak: 0, log: [] }, "t") } }, commitOf: async () => null });
    await mkdir(path.join(store, "workflow-runs"), { recursive: true });
    write = (r: WorkflowRun) => writeFile(path.join(store, "workflow-runs", `${r.id}.json`), JSON.stringify(r));
    await write(run("20261031-100000-gig-aaaa", "gig", "2026-10-31T10:00:00Z", [item("review@a", "review", "done"), item("review@b", "review", "done")], "done"));
    await write(run("20261031-110000-shorts-bbbb", "shorts", "2026-10-31T11:00:00Z", [item("review@a", "review", "done")], "done"));
    await write(run("20261031-090000-gig-cccc", "gig", "2026-10-31T09:00:00Z", [item("review@a", "review", "parked", "short-a"), item("review@b", "review", "parked", "short-b"), item("sync@c", "sync", "parked", "short-c"), item("review@d", "review", "done")], "parked"));
  });
  afterAll(() => engine.close());

  it("lists the run waiting on the owner first, the rest newest first, each with its counts and waiting compositions", async () => {
    const runs = await list();
    expect(runs.map((r) => r.id)).toEqual(["20261031-090000-gig-cccc", "20261031-110000-shorts-bbbb", "20261031-100000-gig-aaaa"]);
    expect(runs[0]).toMatchObject({ workflow: "gig", state: "parked", parked: 3, counts: { parked: 3, done: 1 }, startedAt: "2026-10-31T09:00:00Z" });
    // The sync step is Continued with its offsets in the run panel, so no bar names its composition.
    expect(runs[0]!.waiting).toEqual([
      { item: "review@a", composition: "short-a" },
      { item: "review@b", composition: "short-b" },
    ]);
    expect(runs[1]).toMatchObject({ parked: 0, waiting: [] });
  });

  it("keeps the runs of a workflow, in a state, or waiting on a composition", async () => {
    expect((await list("?workflow=gig")).map((r) => r.id)).toEqual(["20261031-090000-gig-cccc", "20261031-100000-gig-aaaa"]);
    expect((await list("?state=done")).map((r) => r.workflow)).toEqual(["shorts", "gig"]);
    expect((await list("?composition=short-b")).map((r) => r.id)).toEqual(["20261031-090000-gig-cccc"]);
    expect(await list("?composition=short-c")).toEqual([]);
    expect((await engine.app.inject({ method: "GET", url: "/api/workflow-runs?state=nope" })).statusCode).toBe(400);
  });

  it("counts a sync check and a held producer as parked, and names only cuts and edits as waiting", async () => {
    const cut = { ...item("review@cut", "review", "parked"), inputs: { cut: { kind: "cut" as const, id: "opener", data: { source: "show" } } } };
    const held = { ...item("film@run", "film", "parked"), parked: "producer" as const, error: "producer held" };
    await write(run("20261030-040000-cuts-and-sync-dddd", "cuts-and-sync", "2026-10-30T04:00:00Z", [cut, item("sync@a", "sync", "parked", "show")], "parked"));
    await write(run("20261030-030000-edits-eeee", "edits", "2026-10-30T03:00:00Z", [item("review@a", "review", "parked", "short-1"), item("review@b", "review", "parked", "short-2")], "parked"));
    await write(run("20261030-020000-sync-only-ffff", "sync-only", "2026-10-30T02:00:00Z", [item("sync@a", "sync", "parked", "show")], "parked"));
    await write(run("20261030-010000-producer-held-9999", "producer-held", "2026-10-30T01:00:00Z", [held], "parked"));
    const runs = (await list("?state=parked")).filter((r) => r.workflow !== "gig");
    expect(runs.map((r) => [r.workflow, r.parked, r.waiting.length])).toEqual([["cuts-and-sync", 2, 1], ["edits", 2, 2], ["sync-only", 1, 0], ["producer-held", 1, 0]]);
    if (process.env.UPDATE_RUNS) await writeFile(WAITING_FIXTURE, `${JSON.stringify(runs, null, 2)}\n`);
    expect(runs).toEqual(JSON.parse(await readFile(WAITING_FIXTURE, "utf8")));
  });
});
