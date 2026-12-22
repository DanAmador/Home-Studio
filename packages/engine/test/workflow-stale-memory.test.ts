import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Workflow, WorkflowRun } from "@homestudio/contract/api";
import { EventHub } from "../src/events";
import { Store } from "../src/store";
import { Conductor } from "../src/workflows/conductor";
import type { NodeEntry, Port } from "../src/workflows/nodes";
import { BUILTINS } from "../src/workflows/nodes/builtins";

/**
 * Replaced footage and deleted exports are noticed (708): a remembered answer is not used for a recording whose file changed size or date,
 * nor for a render whose folder is gone; and a step's source can not change under the version it states.
 */

const port = (name: string, kind: Port["kind"]): Port => ({ name, kind, description: "" });
const REC = "show/set.mp4";
let root: string;
let store: Store;
const calls: Record<string, number> = { learn: 0, draw: 0 };

const node = (id: string, makes: Port, outputs: NodeEntry["outputs"]): NodeEntry => ({
  id,
  version: "1",
  about: id,
  takes: [port("recording", "recording")],
  makes: [makes],
  params: { type: "object", properties: {} },
  lane: "instant",
  tool: `fake_${id}`,
  cache: true,
  family: "make",
  args: () => ({}),
  outputs,
});
const learn = node("learn", port("tracks", "tracks"), (_a, inputs) => ({ tracks: { kind: "tracks", id: (inputs.recording as { id: string }).id } }));
const draw = node("draw", port("render", "render"), () => ({ render: [{ kind: "render", id: "r1", data: { composition: "set", format: "9x16" } }] }));
const render = path.join.bind(path, "renders", "set", "9x16", "r1");

let c: Conductor;
beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "stale-memory-"));
  store = new Store(root);
  await mkdir(path.join(root, "library", "show"), { recursive: true });
  await writeFile(path.join(root, "library", "show", "set.mp4"), "old footage");
  const call = async (tool: string) => {
    calls[tool.replace("fake_", "")]!++;
    return {};
  };
  c = new Conductor({ store, nodes: () => [learn, draw], call, hub: new EventHub(), job: async () => null, cancelJob: () => undefined, exists: () => true, compositionHead: async () => null });
});
afterAll(async () => {
  await c.stop();
  await rm(root, { recursive: true, force: true });
});

const once = async (w: Workflow) => {
  const started = await c.run(w, { input: { recording: { kind: "recording", id: REC } } });
  for (let i = 0; ; i++) {
    const run = (await c.get(started.id))!;
    if (run.state === "done") return run.items[0]!.state;
    if (i > 400) throw new Error(`never done: ${JSON.stringify(run.items)}`);
    await new Promise((r) => setTimeout(r, 25));
  }
};
const wf = (id: string): Workflow => ({ id, name: id, inputs: { recording: "recording" }, nodes: [{ id, node: id }] });

describe("what a run remembers", () => {
  it("runs a step again once its recording's file is replaced (size or date), and not before", async () => {
    expect(await once(wf("learn"))).toBe("done");
    expect(await once(wf("learn"))).toBe("cached");
    const file = path.join(root, "library", "show", "set.mp4");
    await writeFile(file, "a better, longer file");
    expect(await once(wf("learn"))).toBe("done");
    expect(await once(wf("learn"))).toBe("cached");
    // Same size, new date.
    await utimes(file, new Date(2020, 1, 1), new Date(2020, 1, 1));
    expect(await once(wf("learn"))).toBe("done");
  });

  it("renders again when the export it remembers was deleted", async () => {
    await mkdir(path.join(root, render()), { recursive: true });
    expect(await once(wf("draw"))).toBe("done");
    expect(await once(wf("draw"))).toBe("cached");
    await rm(path.join(root, render()), { recursive: true });
    expect(existsSync(path.join(root, render()))).toBe(false);
    expect(await once(wf("draw"))).toBe("done");
  });
});

/**
 * Each shipped step's source against its stated version: `node-versions.json` holds a fingerprint of each at the version it was written for.
 * Changing a step (its about, params, prompt default or the functions it names) without raising `version` fails here; raise it, then refresh
 * the file with `UPDATE_NODE_VERSIONS=1 pnpm --filter @homestudio/engine exec vitest run workflow-stale-memory`.
 * ponytail: the fingerprint is the step's own functions and schema, not the helpers they call; a change down there is a version for its author to raise.
 */
describe("a step's version", () => {
  const file = path.join(__dirname, "node-versions.json");
  const fingerprint = (n: NodeEntry) => createHash("sha256").update(JSON.stringify({ about: n.about, takes: n.takes, makes: n.makes, params: n.params, lane: n.lane, tool: n.tool, cache: n.cache, fns: [n.args, n.outputs, n.before, n.run, n.reads, n.parks, n.uncached, n.refuses, n.toolFor].map((f) => (f ? f.toString().replace(/\s+/g, " ") : null)) })).digest("hex").slice(0, 16);
  const now = Object.fromEntries(BUILTINS.map((n) => [n.id, { version: n.version, source: fingerprint(n) }]));

  it("is raised whenever the step's source changes", () => {
    if (process.env.UPDATE_NODE_VERSIONS) writeFileSync(file, `${JSON.stringify(now, null, 2)}\n`);
    const then = JSON.parse(readFileSync(file, "utf8")) as typeof now;
    const unraised = Object.entries(now).filter(([id, n]) => then[id]?.version === n.version && then[id]?.source !== n.source).map(([id, n]) => `${id}@${n.version}`);
    expect(unraised, "These steps changed and still say the version they had: raise it, then refresh node-versions.json.").toEqual([]);
    const missing = Object.keys(now).filter((id) => !then[id]);
    expect(missing, "These steps are not in node-versions.json: refresh it.").toEqual([]);
  });

  it("names a changed step that kept its version", () => {
    const first = BUILTINS.find((n) => n.id === "check-joke")!;
    const changed = { ...first, about: `${first.about} Also this.` };
    expect(fingerprint(changed)).not.toBe(fingerprint(first));
  });
});
