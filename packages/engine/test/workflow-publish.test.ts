import { mkdirSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Job, RenderJob, Workflow, WorkflowRun } from "@homestudio/contract/api";
import { Compositions } from "../src/compositions/compositions";
import { registerConnections } from "../src/connections/routes";
import { ConnectionError } from "../src/connections/youtube-oauth";
import { writeConnection } from "../src/connections/youtube-store";
import type { VideoSnippet, VideoStatus, YouTubeApi } from "../src/connections/youtube-upload";
import { EventHub } from "../src/events";
import { Operations } from "../src/operations";
import { ProducerFiles } from "../src/producer-files";
import { Store } from "../src/store";
import { BUILTIN_WORKFLOWS, Conductor, kindOf, nodeRegistry, youtubeConnector, type CallTool, type NodeEntry } from "../src/workflows";
import { BUILTINS } from "../src/workflows/nodes/builtins";
import { check } from "../src/workflows/run";
import { FakeConnector } from "./fake-connector";
import { makeStore } from "./fixtures";

/**
 * Publish to YouTube and the built-in Publish approved cuts (gig-stress-test 354), with a fake connector: the run reaches the
 * publish only after Review, a tool call goes up private unless it says, a restart mid-send never sends again, and the item
 * and the record say what made them. Then the real YouTube connector over a fake `YouTubeApi`: the words come from the cut's
 * delivery and title, the privacy and schedule are what was asked, and a take sent once is refused. Nothing reaches YouTube.
 */

const PORT = 4999;
const HOST = `127.0.0.1:${PORT}`;
const RENDER = "20261101-120000-v1";
const publishApproved = BUILTIN_WORKFLOWS.find((w) => w.id === "publish-approved-cuts")!;

let root: string;
let store: Store;
let compositions: Compositions;
let app: FastifyInstance;
let operations: Operations;
let fake: FakeConnector;
let hub: EventHub;
const jobs = new Map<string, Job>();
const calls: string[] = [];
/** The cuts the fake source says are approved (`cuts` answers them as `approved`, 497). */
const approvedCuts = new Set<string>();
const conductors: Conductor[] = [];

/** Calls a tool as the engine's conductor does: the route's own, for `send_to_youtube`; a fake renderer for `render`; `add_format` passes. */
const call: CallTool = async (name, args) => {
  if (name === "projects") return { projects: [] };
  calls.push(name);
  if (name === "add_format") return {};
  if (name === "cuts") return { ranges: [...approvedCuts].map((id) => ({ id, approved: true, decided: { by: "person", at: "2026-01-01T00:00:00Z" } })) };
  if (name === "render" || name === "render_cut") {
    const id = `render-job-${jobs.size + 1}`;
    const job = { kind: "render", lane: "renders", id, state: "queued", composition: args.composition ?? args.name, format: "9x16", render: null, error: null, ...(name === "render_cut" ? { cut: args.id } : {}) } as unknown as Job;
    jobs.set(id, job);
    return job;
  }
  const tool = operations.tools(true).find((t) => t.name === name);
  if (!tool) throw new Error(`No tool "${name}".`);
  const { status, body } = await tool.call(args, HOST);
  if (status >= 300) throw new Error(`${name} answered ${status}: ${(body as { message?: string } | null)?.message ?? JSON.stringify(body)}`);
  return body;
};

const conductor = () => {
  const c = new Conductor({ store, nodes: () => BUILTINS, call, hub, job: async (id) => jobs.get(id) ?? null, cancelJob: () => undefined, exists: () => true, compositionHead: async () => "e1", log: () => undefined });
  conductors.push(c);
  return c;
};
/** The render job ends, as the renderer lane tells the hub. */
const rendered = (id: string) => {
  const job = { ...jobs.get(id)!, state: "done", render: RENDER } as unknown as RenderJob;
  // The render's folder is in Exports, as a real one's is: a run remembers a render only while its files are there (708).
  mkdirSync(path.join(root, "renders", job.composition, job.format ?? "", RENDER), { recursive: true });
  jobs.set(id, job as unknown as Job);
  hub.emit({ type: "job", job });
};
const until = async (c: Conductor, id: string, ok: (run: WorkflowRun) => boolean): Promise<WorkflowRun> => {
  for (let i = 0; ; i++) {
    const run = (await c.get(id))!;
    if (ok(run)) return run;
    if (i > 400) throw new Error(`Run ${id} never got there: ${JSON.stringify(run.items.map((x) => [x.id, x.state, x.error]))}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};
const item = (run: WorkflowRun, node: string) => run.items.find((i) => i.node === node)!;
const input = { composition: { kind: "composition" as const, id: "cut-a" } };

beforeEach(async () => {
  root = await makeStore();
  store = new Store(root);
  compositions = new Compositions(store, () => null, new ProducerFiles(store));
  fake = new FakeConnector();
  hub = new EventHub();
  jobs.clear();
  calls.length = 0;
  approvedCuts.clear();
  app = Fastify();
  operations = new Operations(app);
  registerConnections(app, { store, port: PORT, compositions, env: {}, youtube: fake });
  await app.ready();
});

afterEach(async () => {
  for (const c of conductors.splice(0)) await c.stop();
  await app.close();
});

describe("the Publish to YouTube node", () => {
  it("is an output acting on YouTube, takes the owner's approval and the renders, and is private unless said", () => {
    const node = BUILTINS.find((n) => n.id === "publish-youtube")!;
    expect(kindOf(node)).toBe("output");
    expect(node).toMatchObject({ connector: "youtube", tool: "send_to_youtube", lane: "instant", cache: false, version: "1.1.0" });
    // An approved range is sent from its source's renders, with its own name as the title and confirm set.
    const range = { approved: { kind: "approved" as const, id: "src", data: { cut: "r1", name: "Opener" } }, render: [{ kind: "render" as const, id: RENDER, data: { composition: "src", format: "9x16" } }] };
    expect(node.args(range, {})).toEqual({ name: "src", title: "Opener", confirm: true, renders: [{ format: "9x16", render: RENDER }], privacy: "private" });
    expect(node.takes.map((p) => [p.name, p.kind, p.list ?? false])).toEqual([["approved", "approved", false], ["render", "render", true]]);
    expect((node.params.properties as Record<string, { default?: unknown }>).privacy!.default).toBe("private");
  });

  it("can't be wired without a Review: only Review makes `approved`", () => {
    const unreviewed: Workflow = {
      id: "straight-up",
      name: "Straight up",
      inputs: { composition: "composition" },
      nodes: [
        { id: "format", node: "format", from: { composition: "composition" } },
        { id: "publish", node: "publish-youtube", from: { approved: "format.composition" } },
      ],
    };
    expect(check(unreviewed, BUILTINS).problems).toContain("nodes[1].from.approved: it takes approved, and format.composition is composition.");
    expect(check(publishApproved, BUILTINS).problems).toEqual([]);
  });

  it("refuses at start a node that names a connector the engine hasn't", () => {
    const stray = { ...BUILTINS.find((n) => n.id === "publish-youtube")!, id: "publish-elsewhere", tool: null, connector: "myspace" } as unknown as NodeEntry;
    expect(() => nodeRegistry([], { entries: () => [] }, [stray])).toThrow('The node "publish-elsewhere" acts on the connector "myspace", which the engine hasn\'t.');
  });

  it("sends nothing from a renders list of another composition", () => {
    const node = BUILTINS.find((n) => n.id === "publish-youtube")!;
    expect(() => node.args({ approved: { kind: "approved", id: "cut-a" }, render: [{ kind: "render", id: RENDER, data: { composition: "cut-b", format: "9x16" } }] }, {})).toThrow('No render of "cut-a" came in to send');
  });
});

describe("the send_to_youtube tool", () => {
  it("goes up private from a tool call whatever it asks, and from the studio's Send unless that asks for more", async () => {
    const tool = operations.tools(true).find((t) => t.name === "send_to_youtube")!;
    expect(tool.readOnly).toBe(false);
    expect(tool.annotations.openWorldHint).toBe(true);
    // A run's provenance isn't Claude's to give.
    expect(Object.keys(tool.inputSchema.shape)).not.toContain("run");
    expect((await tool.call({ name: "cut-a", renders: [{ format: "9x16", render: RENDER }] }, HOST)).status).toBe(200);
    expect((await tool.call({ name: "cut-a", renders: [{ format: "9x16", render: RENDER }], privacy: "public" }, HOST)).status).toBe(200);
    const studio = await app.inject({ method: "POST", url: "/api/compositions/cut-a/send/youtube", payload: { formats: ["9x16"] } });
    expect(studio.statusCode).toBe(200);
    const chosen = await app.inject({ method: "POST", url: "/api/compositions/cut-a/send/youtube", payload: { formats: ["9x16"], privacy: "unlisted" } });
    expect(chosen.statusCode).toBe(200);
    expect(fake.acts.map((a) => [a.args.privacy, a.ctx.at])).toEqual([["private", null], ["private", null], ["private", null], ["unlisted", null]]);
  });

  it("is listed with the connections read, which never answers a token", async () => {
    const tool = operations.tools(false).find((t) => t.name === "connections")!;
    expect(tool.readOnly).toBe(true);
    const { status, body } = await tool.call({}, HOST);
    expect(status).toBe(200);
    expect(body).toEqual({ youtube: { state: "no-credentials" } });
  });
});

describe("the Publish approved cuts workflow, with a fake connector", () => {
  it("parks at Review and acts nothing; Continue renders, then publishes that render once, private, saying the run and item", async () => {
    const c = conductor();
    await c.start();
    const started = await c.run(publishApproved, { input });
    const parked = await until(c, started.id, (r) => r.state === "parked");
    expect(item(parked, "review")).toMatchObject({ state: "parked", parked: "review" });
    expect(item(parked, "publish").state).toBe("planned");
    expect(fake.acts).toEqual([]);
    expect(calls).toEqual(["add_format"]);

    await c.continue(started.id, null);
    const rendering = await until(c, started.id, (r) => item(r, "render")?.jobs?.length === 1);
    expect(fake.acts).toEqual([]);
    rendered(item(rendering, "render").jobs![0]!);
    const done = await until(c, started.id, (r) => r.state === "done");

    const publish = item(done, "publish");
    expect(publish.state).toBe("done");
    expect(fake.checks).toHaveLength(1);
    expect(fake.acts).toHaveLength(1);
    expect(fake.acts[0]!.args).toEqual({ name: "cut-a", renders: [{ format: "9x16", render: RENDER }], privacy: "private" });
    expect(fake.acts[0]!.ctx.at).toEqual({ run: started.id, item: publish.id, node: "publish-youtube@1.1.0" });
    // What it made says what made it: the run, the item, the node at its version and the connector at its.
    expect(publish.outputs!.sent).toEqual([
      { kind: "render", id: RENDER, data: expect.objectContaining({ videoId: "fakevideo01", privacy: "private", privacyMade: "private", run: started.id, item: publish.id, node: "publish-youtube@1.1.0", connector: "youtube@0.0.0-fake" }) },
    ]);
  });

  it("a cut approved already (in Finish shorts) goes on with no second Review, and its render is reused the second time", async () => {
    approvedCuts.add("r1");
    const cut = { cut: { kind: "cut" as const, id: "r1", data: { source: "cut-a", name: "Opener", from: 1, to: 9 } } };
    const c = conductor();
    await c.start();
    const started = await c.run(publishApproved, { input: cut });
    const rendering = await until(c, started.id, (r) => item(r, "render")?.jobs?.length === 1);
    // No item of this run was ever parked: the Review passed on the owner's earlier yes.
    expect(item(rendering, "review")).toMatchObject({ state: "done" });
    expect(item(rendering, "review").outputs!.approved).toEqual({ kind: "approved", id: "cut-a", data: { cut: "r1", name: "Opener" } });
    expect(calls).toEqual(["cuts", "add_format", "render_cut"]);
    rendered(item(rendering, "render").jobs![0]!);
    // The range goes up from its source's render, with its own name as the title.
    const done = await until(c, started.id, (r) => r.state === "done");
    expect(item(done, "publish")).toMatchObject({ state: "done" });
    expect(fake.acts[0]!.args).toMatchObject({ name: "cut-a", title: "Opener", privacy: "private" });
    // The same cut again takes its delivery render as it was: nothing is rendered twice.
    const second = await c.run(publishApproved, { input: cut });
    const reused = await until(c, second.id, (r) => r.state === "failed" || r.state === "done");
    expect(item(reused, "render")).toMatchObject({ state: "cached" });
    expect(calls.filter((name) => name === "render_cut")).toHaveLength(1);
  });

  it("a cut nobody approved waits on one Review, whatever the caller says of it", async () => {
    const claimed = { cut: { kind: "cut" as const, id: "r2", data: { source: "cut-a", name: "Closer", approved: true } } };
    const c = conductor();
    await c.start();
    const started = await c.run(publishApproved, { input: claimed });
    const parked = await until(c, started.id, (r) => r.state === "parked");
    expect(item(parked, "review")).toMatchObject({ state: "parked", parked: "review" });
    expect(item(parked, "review").inputs.cut).toEqual({ kind: "cut", id: "r2", data: { source: "cut-a", name: "Closer" } });
    expect(item(parked, "render").state).toBe("planned");
    expect(fake.acts).toEqual([]);
  });

  it("holds the same render and Review words as Finish shorts, so one approved cut is one Review and one render", () => {
    const finish = BUILTIN_WORKFLOWS.find((w) => w.id === "finish-shorts")!;
    const params = (w: Workflow) => ({ quality: "delivery", ...(w.nodes.find((n) => n.node === "render")!.params ?? {}) });
    expect(params(publishApproved)).toEqual(params(finish));
    expect(check(publishApproved, BUILTINS).problems).toEqual([]);
  });

  it("schedules it when the publish step says when", async () => {
    const at = new Date(Date.now() + 86_400_000).toISOString();
    const c = conductor();
    await c.start();
    const started = await c.run(publishApproved, { input, overrides: { publish: { publish_at: at } } });
    await until(c, started.id, (r) => r.state === "parked");
    await c.continue(started.id, null);
    rendered(item(await until(c, started.id, (r) => item(r, "render")?.jobs?.length === 1), "render").jobs![0]!);
    await until(c, started.id, (r) => r.state === "done");
    expect(fake.acts[0]!.args).toMatchObject({ privacy: "private", publishAt: at });
  });

  it("fails the item with nothing acted when the check refuses (not connected)", async () => {
    fake.refuse = new ConnectionError(409, "YouTube isn't connected, so nothing can be sent. Connect it first.", true);
    const c = conductor();
    await c.start();
    const started = await c.run(publishApproved, { input });
    await until(c, started.id, (r) => r.state === "parked");
    await c.continue(started.id, null);
    rendered(item(await until(c, started.id, (r) => item(r, "render")?.jobs?.length === 1), "render").jobs![0]!);
    const failed = await until(c, started.id, (r) => r.state === "failed");
    expect(item(failed, "publish")).toMatchObject({ state: "failed", error: expect.stringContaining("send_to_youtube answered 409: YouTube isn't connected") });
    expect(fake.checks).toHaveLength(1);
    expect(fake.acts).toEqual([]);
  });

  it("never sends twice after a restart: an item left mid-send fails with where to look", async () => {
    const release = fake.hold();
    const first = conductor();
    await first.start();
    const started = await first.run(publishApproved, { input });
    await until(first, started.id, (r) => r.state === "parked");
    await first.continue(started.id, null);
    rendered(item(await until(first, started.id, (r) => item(r, "render")?.jobs?.length === 1), "render").jobs![0]!);
    await until(first, started.id, (r) => item(r, "publish")?.state === "running");
    for (let i = 0; fake.acts.length === 0 && i < 200; i++) await new Promise((resolve) => setTimeout(resolve, 10));
    expect(fake.acts).toHaveLength(1);
    // The engine stops while YouTube has the file; the next one takes the run up.
    await first.stop();
    const second = conductor();
    await second.start();
    const after = await until(second, started.id, (r) => r.state === "failed");
    expect(item(after, "publish")).toMatchObject({ state: "failed", error: expect.stringMatching(/stopped while this step was acting on youtube; it may have done it already.*isn't done twice.*YouTube Studio/) });
    release();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fake.acts).toHaveLength(1);
  });
});

describe("the YouTube connector, over a fake YouTube", () => {
  const env = { HOMESTUDIO_YOUTUBE_CLIENT_ID: "client-id", HOMESTUDIO_YOUTUBE_CLIENT_SECRET: "client-secret" };
  const sends: { snippet: VideoSnippet; status: VideoStatus }[] = [];
  const api: YouTubeApi = {
    async insert({ snippet, status, onProgress, bytes }) {
      sends.push({ snippet, status });
      onProgress(bytes);
      return { videoId: `vid${String(sends.length).padStart(8, "0")}`, privacyStatus: status.privacyStatus };
    },
  };
  // Google's token endpoint, faked: an access token for the stored refresh token.
  const fetch_ = (async () => new Response(JSON.stringify({ access_token: "ya29.fake" }), { status: 200, headers: { "content-type": "application/json" } })) as unknown as typeof fetch;
  const youtube = () => youtubeConnector({ store, compositions, env, fetch_, api });
  const at = { run: "20261101-120000-publish-approved-cuts-ab12", item: "publish@composition:cut-a", node: "publish-youtube@1.0.0" };

  beforeEach(async () => {
    sends.length = 0;
    await compositions.create({ name: "cut-a", shots: [], width: 1080, height: 1920, title: "The pigeon bit", about: "Ten seconds on pigeons." });
    const folder = store.path(`renders/cut-a/9x16/${RENDER}`);
    await mkdir(folder, { recursive: true });
    await writeFile(path.join(folder, "render.mp4"), "bytes of a video");
    await writeFile(path.join(folder, "render.json"), "{}");
  });

  it("says no-credentials, disconnected and connected, and never the token", async () => {
    expect(await youtubeConnector({ store, compositions, env: {}, api }).status()).toEqual({ state: "no-credentials" });
    expect(await youtube().status()).toEqual({ state: "disconnected" });
    await writeConnection(store, { account: "test-channel@example.com", connectedAt: "2026-11-01T09:00:00.000Z", audited: false, refreshToken: "1//refresh" });
    expect(await youtube().status()).toEqual({ state: "connected", account: "test-channel@example.com" });
  });

  it("sends the render it is given with the cut's words, private and scheduled as asked, records what made it, and refuses it a second time", async () => {
    await writeConnection(store, { account: "test-channel@example.com", connectedAt: "2026-11-01T09:00:00.000Z", audited: false, refreshToken: "1//refresh" });
    const publishAt = new Date(Date.now() + 86_400_000).toISOString();
    const args = { name: "cut-a", renders: [{ format: "9x16", render: RENDER }], privacy: "private" as const, publishAt };
    await youtube().check(args);
    expect(sends).toEqual([]);
    const { sent, privacy } = await youtube().act(args, { at });
    // No delivery words yet: the cut's own title and about go.
    expect(sends).toEqual([{ snippet: { title: "The pigeon bit", description: "Ten seconds on pigeons.", tags: [], categoryId: "28" }, status: { privacyStatus: "private", publishAt, selfDeclaredMadeForKids: false } }]);
    expect(privacy).toEqual({ "9x16": "private" });
    expect(sent[0]).toMatchObject({ format: "9x16", render: RENDER, videoId: "vid00000001", privacy: "private", publishAt, run: at.run, item: at.item, node: at.node, connector: "youtube@1.0.0" });
    // The delivery records the video; ponytail: its file keeps what sent it once its reader knows those fields (after 348), the run's item does now.
    expect((await compositions.delivery("cut-a")).sent).toEqual([expect.objectContaining({ format: "9x16", render: RENDER, videoId: "vid00000001" })]);
    // A second run of the same take is refused before anything goes, with the link to the first.
    await expect(youtube().check(args)).rejects.toMatchObject({ status: 409, message: expect.stringContaining("was already sent to YouTube") });
    await expect(youtube().act(args, { at })).rejects.toMatchObject({ status: 409, leftNothingUp: true });
    expect(sends).toHaveLength(1);
  });

  it("sends a range with its own title and description in place of the composition's, even when its render record marks a range", async () => {
    await writeConnection(store, { account: "test-channel@example.com", connectedAt: "2026-11-01T09:00:00.000Z", audited: false, refreshToken: "1//refresh" });
    await writeFile(store.path(`renders/cut-a/9x16/${RENDER}/render.json`), JSON.stringify({ quality: "delivery", range: { from: 1, to: 9 } }));
    const unconfirmed = { name: "cut-a", renders: [{ format: "9x16", render: RENDER }], title: "Opener", description: "The opening bit." };
    await expect(youtube().check(unconfirmed)).rejects.toMatchObject({ status: 409, message: expect.stringContaining("with confirm") });
    await youtube().check({ ...unconfirmed, confirm: true });
    await youtube().act({ ...unconfirmed, confirm: true }, { at: null });
    expect(sends[0]!.snippet).toMatchObject({ title: "Opener", description: "The opening bit." });
  });

  it("takes the delivery's words over the cut's, and refuses a schedule that isn't private or has passed", async () => {
    await writeConnection(store, { account: "test-channel@example.com", connectedAt: "2026-11-01T09:00:00.000Z", audited: false, refreshToken: "1//refresh" });
    await compositions.setDelivery("cut-a", { title: "Pigeons, explained", description: "A bit about pigeons.", tags: ["comedy"] });
    const renders = [{ format: "9x16", render: RENDER }];
    await expect(youtube().check({ name: "cut-a", renders, privacy: "public", publishAt: new Date(Date.now() + 86_400_000).toISOString() })).rejects.toMatchObject({ status: 400, message: expect.stringContaining("leave privacy private") });
    await expect(youtube().check({ name: "cut-a", renders, publishAt: "2020-01-01T00:00:00Z" })).rejects.toMatchObject({ status: 400, message: expect.stringContaining("has passed") });
    await youtube().act({ name: "cut-a", renders, privacy: "unlisted" }, { at: null });
    expect(sends[0]).toEqual({ snippet: { title: "Pigeons, explained", description: "A bit about pigeons.", tags: ["comedy"], categoryId: "28" }, status: { privacyStatus: "unlisted", selfDeclaredMadeForKids: false } });
  });

  it("refuses before anything goes when YouTube isn't connected", async () => {
    await expect(youtube().check({ name: "cut-a", renders: [{ format: "9x16", render: RENDER }] })).rejects.toMatchObject({ status: 409, leftNothingUp: true, message: expect.stringContaining("isn't connected") });
    expect(sends).toEqual([]);
  });
});
