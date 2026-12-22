import { existsSync } from "node:fs";
import { mkdtemp, readFile, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type SourceCuts, type Workflow, type WorkflowRun, withPreset } from "@homestudio/contract/api";
import type { Segment } from "@homestudio/contract/tracks";
import { createAgentSessions } from "../src/agent/create-agent";
import { EventHub } from "../src/events";
import { PrepCatalog } from "../src/prep/catalog";
import { PrepRunner } from "../src/prep/runner";
import { Store } from "../src/store";
import { BUILTIN_WORKFLOWS } from "../src/workflows/builtins";
import { Conductor } from "../src/workflows/conductor";
import type { CallTool, NodeEntry } from "../src/workflows/nodes";
import { BUILTINS } from "../src/workflows/nodes/builtins";
import { type BitsEngine, SCORED, LAUGHS, startBits } from "./bits-fixtures";
import { installCodex } from "./codex-fixtures";
import { fixtureLibrary, manifest, writeModule } from "./prep-fixtures";
import { REC } from "./tracks-fixtures";

/**
 * Find clips on Codex (777): both places it asks an agent, on a fake `codex` command that prints a real turn's lines. Its prep
 * asks what the clips are (the sections module, a program of its own), then its Stand-up steps pick, check and cut them. The
 * prompts are the shipped ones. The prep's other steps (words, laughs) are fixtures. Needs ffmpeg on PATH.
 */

const scratch = async () => realpath(await mkdtemp(path.join(tmpdir(), "homestudio-codex-clips-")));

describe("Find clips on Codex", () => {
  let b: BitsEngine;
  beforeAll(async () => {
    b = await startBits();
    await b.call("PATCH", `/api/library/recordings/${REC}/tracks/edits`, { queries: { put: [LAUGHS, SCORED] } });
  });
  afterAll(() => b.close());

  it("finds the bits: the prep's own step asks Codex on the chosen account and writes the list it answers", async () => {
    const f = await fixtureLibrary();
    const words = ["Thanks for coming.", "I bought a bicycle.", "It bought me back."].flatMap((line, l) => line.split(" ").map((text, i) => ({ id: `w${l}-${i}`, text, start: l * 4 + i * 0.4, end: l * 4 + i * 0.4 + 0.4 })));
    await writeModule(f.modules, manifest({ id: "words.fake", takes: [{ name: "recording", kind: "recording" }], makes: [{ name: "transcript", kind: "words" }] }), `
import { readFileSync, writeFileSync } from "node:fs";
const req = JSON.parse(readFileSync(0, "utf8"));
writeFileSync(req.outputs.transcript, JSON.stringify({ words: ${JSON.stringify(words)} }));
console.log(JSON.stringify({ done: {} }));
`);
    const dir = await scratch();
    const codex = await installCodex(dir, [{ when: "What a bit is here", say: { sections: [{ start: 2, end: 3, title: "The bicycle", kind: "story", closer: 3, standsAlone: true }] } }]);
    const catalog = new PrepCatalog({ folders: [f.modules, path.resolve(import.meta.dirname, "../../prep-modules/sections-claude")] });
    await catalog.scan();
    const runner = new PrepRunner({ library: f.library, root: f.root, cacheDir: f.cacheDir, catalog, tools: { agent: [codex.command, "--model", "gpt-x"] }, agentEnv: { ...codex.env, CODEX_HOME: "/homes/codex-work" } });
    // `model: haiku` is one of Claude's names: Codex keeps the model it was chosen with.
    const run = await runner.run("inbox/clip.mp4", { id: "bits", name: "Bits", steps: [{ id: "words", capability: "words" }, { id: "bits", capability: "sections", outputs: { sections: "bits" }, params: { label: "bit", kinds: ["story"], prompt: "one routine.", model: "haiku" } }] });
    expect(run.steps.map((s) => [s.id, s.state, s.error])).toEqual([["words", "done", null], ["bits", "done", null]]);
    const bits = JSON.parse(await readFile(path.join(f.root, "inbox", ".meta", "clip.mp4.bits.json"), "utf8")) as Segment[];
    expect(bits).toMatchObject([{ id: "bits-1", label: "bit", title: "The bicycle", attrs: { startLine: 2, endLine: 3 } }]);
    const [call, ...more] = await codex.calls();
    expect(more).toEqual([]);
    expect(call!.home).toBe("/homes/codex-work");
    expect(call!.args.filter((a, i, all) => a === "--model" || all[i - 1] === "--model")).toEqual(["--model", "gpt-x"]);
    expect(call!.args.join(" ")).toContain("sandbox_mode=read-only");
  });

  it("picks, checks and cuts them: the shipped steps' answers come from Codex and the clips are on the recording", async () => {
    const dir = await scratch();
    const picks = [{ unit: "bits-1", reason: "opens well" }, { unit: "bits-2", reason: "a whole joke" }];
    const codex = await installCodex(dir, [{ when: "You pick shorts from a stand-up set.", say: { picks } }, { when: "Each unit below is a stand-up joke", say: { units: [] } }]);
    const agent = { command: codex.command, env: codex.env, model: "gpt-x", timeoutMs: 60_000, plugins: [] };

    // The shipped Stand-up preset up to its cuts, over the bits already found: its prep, and the two steps that need models, are left out.
    const shipped = withPreset(BUILTIN_WORKFLOWS.find((w) => w.id === "find-moments")!, "stand-up")!;
    const kept = shipped.nodes.filter((n) => ["prep", "pick", "check", "cut", "hook"].includes(n.id));
    const workflow: Workflow = {
      ...shipped,
      inputs: { recording: "recording" },
      form: undefined,
      nodes: kept.map((n) => {
        if (n.id === "prep") return { id: "prep", node: "source" };
        if (n.id === "check") return { ...n, from: { ...n.from, tracks: "prep.tracks" } };
        // The fixture's bits are seconds long, and nobody is named on its stage.
        if (n.id === "pick") {
          const { group_by: _group, skip: _skip, per_group: _each, ...params } = n.params as Record<string, unknown>;
          return { ...n, params: { ...params, min_s: 0, curve: { handle: "laughs" }, count: 2 } };
        }
        if (n.id === "cut") return { ...n, from: { bit: "check.units" } };
        return n;
      }),
    };
    const prep = BUILTINS.find((n) => n.id === "prep")!;
    const source: NodeEntry = { ...prep, id: "source", takes: [prep.takes.find((t) => t.name === "recording")!], params: { type: "object", properties: {} }, lane: "instant", tool: "recording_tracks", cache: false, args: () => ({ recording: REC }) };
    const call: CallTool = async (name, args) => {
      const { status, body } = await b.engine.operations.tools(true).find((t) => t.name === name)!.call(args, "localhost:80");
      if (status >= 300) throw new Error(`${name} ${status}: ${JSON.stringify(body)}`);
      return body;
    };
    const conductor = new Conductor({
      store: new Store(b.store),
      nodes: () => [source, ...BUILTINS],
      call,
      hub: new EventHub(),
      job: async () => null,
      cancelJob: () => undefined,
      exists: (name) => existsSync(path.join(b.store, "compositions", name, "composition.json")),
      compositionHead: async () => null,
      agent: { sessions: createAgentSessions(agent), mcpUrl: "http://x/mcp" },
    });
    try {
      const started = await conductor.run(workflow, { input: { recording: { kind: "recording", id: REC } } });
      let run: WorkflowRun = started;
      for (let i = 0; run.state === "running" && i < 800; i++) {
        await new Promise((resolve) => setTimeout(resolve, 25));
        run = (await conductor.get(started.id))!;
      }
      expect(run.items.map((i) => [i.id, i.state, i.error ?? null]).filter(([, state]) => state !== "done")).toEqual([]);
      const cuts = (await b.ok<SourceCuts>("cuts", { name: "set" })).ranges;
      expect(cuts.map((r) => (r as { unit?: { id?: string; reason?: string } }).unit?.reason).sort()).toEqual(["a whole joke", "opens well"]);
      const asked = await codex.calls();
      expect(asked).toHaveLength(2);
      for (const { args } of asked) expect(args.join(" ")).toContain("--disable shell_tool");
    } finally {
      await conductor.stop();
    }
  });
});
