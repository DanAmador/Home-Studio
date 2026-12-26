import { cp, mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { NodesAnswer, ProducerSummary, Workflow } from "@homestudio/contract/api";
import { resolveConfig } from "../src/config";
import { CONFIGURATIONS, ConfigurationError, loadConfiguration, shipped, useConfiguration } from "../src/configuration";
import { createEngine } from "../src/server";
import { BUILTIN_WORKFLOWS, shippedWorkflows } from "../src/workflows/builtins";
import { FakeProducer } from "./fake-producer";

/**
 * A configuration is a folder the app loads at start (643): the same engine started on a throwaway store with Acme's lists
 * no comedy or game entry and answers not found for one asked by name; with Everything it lists what it did before.
 */

const COMEDY_STEPS = ["check-joke", "more-clips"];
const COMEDY_WORKFLOWS = ["find-moments-in-a-gig", "comedian-set", "gig-to-shorts", "clips-to-every-moment"];
const COMEDY_PRESETS = ["stand-up", "comedy-show"];
const cleanup: string[] = [];
afterEach(async () => {
  useConfiguration(null);
  for (const d of cleanup.splice(0)) await rm(d, { recursive: true, force: true });
});

async function start(configuration: string | undefined, producers: unknown[] = []) {
  const store = await mkdtemp(path.join(tmpdir(), "hs-config-"));
  cleanup.push(store);
  const config = resolveConfig({ port: 80, store, producers, ...(configuration ? { configuration } : {}) }, store, { HOMESTUDIO_FFMPEG: "ffmpeg", HOMESTUDIO_PLUGINS: process.env.HOMESTUDIO_PLUGINS });
  const engine = await createEngine({ config, adapters: {}, commitOf: async () => null });
  const get = async <T>(url: string) => {
    const r = await engine.app.inject({ method: "GET", url });
    return { status: r.statusCode, body: r.json() as T };
  };
  return { engine, get, config };
}

/** What an owner keeps in a private repo: here the tests' own made-up company and game (test/plugins/samples). */
const PRIVATE = path.join(import.meta.dirname, "plugins/samples");

describe("a private folder beside the app (758)", () => {
  /** The program's own folder as one start sees it, with its shipped configurations and, when asked, the private folder beside it. */
  async function app(withPrivate: boolean) {
    const home = await mkdtemp(path.join(tmpdir(), "hs-beside-"));
    cleanup.push(home);
    await cp(CONFIGURATIONS, path.join(home, "configurations"), { recursive: true });
    if (withPrivate) await cp(PRIVATE, path.join(home, "plugins/private"), { recursive: true });
    return { HOMESTUDIO_HOME: home, HOMESTUDIO_FFMPEG: "ffmpeg" } as NodeJS.ProcessEnv;
  }

  it("alone, the app knows only its own configurations and the game's isn't found", async () => {
    const env = await app(false);
    expect(shipped(env)).toEqual(["comedian", "editor", "everything"]);
    expect(() => loadConfiguration("game", "/tmp", env)).toThrow(/No configuration "game".*The ones here are comedian, editor, everything\./);
  });

  it("put in plugins/, its configurations are listed and the game's producers are back, with no other to see", async () => {
    const env = await app(true);
    expect(shipped(env)).toEqual(["acme", "comedian", "editor", "everything", "game"]);
    const shotsDir = await mkdtemp(path.join(tmpdir(), "hs-beside-shots-"));
    const store = await mkdtemp(path.join(tmpdir(), "hs-beside-store-"));
    cleanup.push(shotsDir, store);
    const producers = [{ id: "game", adapter: "unity", path: shotsDir, shotsDir }, { id: "site", adapter: "browser", url: "http://127.0.0.1:9", shotsDir }];
    const lists = async (configuration: string) => {
      const config = resolveConfig({ port: 80, store, producers, configuration }, store, env);
      const adapter = { create: (p: { id: string }) => new FakeProducer({ active: 0, peak: 0, log: [] }, p.id) };
      const engine = await createEngine({ config, adapters: { unity: adapter, browser: adapter }, commitOf: async () => null });
      try {
        return ((await engine.app.inject({ method: "GET", url: "/api/producers" })).json() as ProducerSummary[]).map((p) => p.id);
      } finally {
        await engine.close();
      }
    };
    expect(await lists("comedian")).not.toContain("game");
    expect(await lists("game")).toContain("game");
  });
});

describe("the starting configurations", () => {
  it("are the two that ship and the tests' own two, and each reads", () => {
    expect(shipped()).toEqual(["acme", "comedian", "editor", "everything", "game"]);
    for (const id of shipped()) expect(loadConfiguration(id)).toMatchObject({ id });
  });

  it("Acme shows no comedy or game entry in any list, and not found by name", async () => {
    const { engine, get } = await start("acme");
    try {
      const workflows = (await get<Workflow[]>("/api/workflows")).body;
      const ids = workflows.filter((w) => !w.prep).map((w) => w.id);
      for (const id of COMEDY_WORKFLOWS) expect(ids).not.toContain(id);
      for (const w of workflows) for (const p of w.presets ?? []) expect(COMEDY_PRESETS).not.toContain(p.id);
      expect(workflows.find((w) => w.id === "find-moments")).toMatchObject({ defaultPreset: "talk" });
      for (const id of COMEDY_WORKFLOWS) expect((await get(`/api/workflows/${id}`)).status, id).toBe(404);

      const nodes = (await get<NodesAnswer>("/api/nodes")).body.nodes.map((n) => n.id);
      for (const id of COMEDY_STEPS) expect(nodes).not.toContain(id);
      expect(nodes).toContain("render");
      // Every step an offered workflow names (its presets' too) is one the configuration offers: nothing offered can't run.
      for (const w of workflows.filter((x) => x.builtin)) {
        for (const n of [...w.nodes, ...(w.presets ?? []).flatMap((p) => p.nodes ?? [])]) {
          if (n.node !== "workflow") expect(nodes, `${w.id}: ${n.node}`).toContain(n.node);
        }
      }
      // A comedy preset asked by name is not found either.
      const gone = await engine.app.inject({ method: "POST", url: "/api/workflows/find-moments/plan", payload: { input: {}, preset: "stand-up" } });
      expect(gone.statusCode).toBeGreaterThanOrEqual(400);
      expect((await get<{ id: string; projectKinds: string[] }>("/api/configuration")).body).toMatchObject({ id: "acme" });
    } finally {
      await engine.close();
    }
  });

  it("Everything lists what the engine shipped before", async () => {
    const { engine, get } = await start(undefined);
    try {
      const ids = (await get<Workflow[]>("/api/workflows")).body.filter((w) => !w.prep).map((w) => w.id);
      expect(ids).toEqual(BUILTIN_WORKFLOWS.map((w) => w.id));
      expect((await get<Workflow>("/api/workflows/comedian-set")).status).toBe(200);
      const nodes = (await get<NodesAnswer>("/api/nodes")).body.nodes.map((n) => n.id);
      for (const id of COMEDY_STEPS) expect(nodes).toContain(id);
      expect(shippedWorkflows().find((w) => w.id === "find-moments")?.presets?.map((p) => p.id)).toEqual(["stand-up", "talk", "every-moment", "comedy-show", "tutorial"]);
    } finally {
      await engine.close();
    }
  });

  it("switching is a restart on the same store: no rebuild", async () => {
    const a = await start("acme");
    await a.engine.close();
    const b = await start("everything");
    try {
      expect((await b.get("/api/workflows/gig-to-shorts")).status).toBe(200);
    } finally {
      await b.engine.close();
    }
  });

  it("a producer whose adapter the configuration doesn't list is not listed", () => {
    const producers = [{ id: "g", adapter: "unity", path: "/tmp/g" }, { id: "w", adapter: "browser", url: "http://x" }];
    const store = "/tmp/hs-x";
    expect(resolveConfig({ store, producers, configuration: "acme" }, store, { HOMESTUDIO_PLUGINS: process.env.HOMESTUDIO_PLUGINS }).producers.map((p) => p.id)).toEqual(["w"]);
    expect(resolveConfig({ store, producers }, store).producers.map((p) => p.id)).toEqual(["g", "w"]);
  });

  it("a folder of its own is a configuration: its workflows and presets join the ones it turns on", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "hs-conf-folder-"));
    cleanup.push(dir);
    await mkdir(path.join(dir, "workflows"));
    await mkdir(path.join(dir, "presets"));
    await writeFile(path.join(dir, "configuration.json"), JSON.stringify({ id: "mine", name: "Mine", parts: { workflows: ["finish-shorts"], steps: "all", presets: "all", producers: "all" } }));
    await writeFile(path.join(dir, "workflows", "mine.json"), JSON.stringify({ id: "mine", name: "Mine", nodes: [], inputs: {} }));
    await writeFile(path.join(dir, "presets", "find-moments.json"), JSON.stringify({ presets: [] }));
    const c = loadConfiguration(dir);
    useConfiguration(c);
    expect(shippedWorkflows().map((w) => w.id)).toEqual(["finish-shorts", "mine"]);
    expect(() => loadConfiguration("nope")).toThrow(ConfigurationError);
  });

  it("filters destinations and brand kit looks by configuration, returning 404 outside it (635)", async () => {
    const { engine, get } = await start("acme");
    try {
      const brands = (await get<{ brands: { id: string }[] }>("/api/brands")).body.brands.map((b) => b.id);
      expect(brands).toContain("acme");
      expect(brands).not.toContain("comedy");
      expect((await get("/api/brands/comedy")).status).toBe(404);
      expect((await get<{ youtube?: unknown }>("/api/connections")).body.youtube).toBeDefined();
    } finally {
      await engine.close();
    }

    const dir = await mkdtemp(path.join(tmpdir(), "hs-conf-dest-"));
    cleanup.push(dir);
    await writeFile(
      path.join(dir, "configuration.json"),
      JSON.stringify({ id: "nodest", name: "No dest", parts: { workflows: "all", steps: "all", presets: "all", producers: "all", destinations: [] } }),
    );
    const closed = await start(dir);
    try {
      expect((await closed.get<{ youtube?: unknown }>("/api/connections")).body).toEqual({});
      expect((await closed.engine.app.inject({ method: "POST", url: "/api/compositions/x/send/youtube", payload: {} })).statusCode).toBe(404);
    } finally {
      await closed.engine.close();
    }
  });

  it("reports configuration counts, reloads from disk and switches unless fixed (646)", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "hs-conf-switch-"));
    cleanup.push(dir);
    await mkdir(path.join(dir, "workflows"));
    await writeFile(
      path.join(dir, "configuration.json"),
      JSON.stringify({ id: "custom", name: "Custom", look: "custom", projectKinds: ["tutorial"], parts: { workflows: ["finish-shorts"], steps: "all", presets: "all", producers: "all" } }),
    );

    const { engine, get } = await start(dir);
    try {
      const initial = (await get<{ id: string; fixed: boolean; counts: { workflows: number; steps: number; looks: number }; available?: { id: string }[] }>("/api/configuration")).body;
      expect(initial.id).toBe("custom");
      expect(initial.fixed).toBe(false);
      expect(initial.counts.workflows).toBe(1);
      expect(initial.counts.steps).toBeGreaterThan(0);
      expect(initial.available?.map((a) => a.id)).toEqual(["acme", "comedian", "editor", "everything", "game"]);

      // Editing configuration.json and calling reload picks up changes in place.
      await writeFile(
        path.join(dir, "configuration.json"),
        JSON.stringify({ id: "custom", name: "Custom Reloaded", look: "custom", projectKinds: ["tutorial"], parts: { workflows: ["finish-shorts", "check-a-clip"], steps: "all", presets: "all", producers: "all" } }),
      );
      const reloaded = (await engine.app.inject({ method: "POST", url: "/api/configuration/reload" })).json() as { name: string; counts: { workflows: number } };
      expect(reloaded.name).toBe("Custom Reloaded");
      expect(reloaded.counts.workflows).toBe(2);

      // Switching between shipped configurations updates active configuration & workflows without restart.
      const toComedian = (await engine.app.inject({ method: "POST", url: "/api/configuration/switch", payload: { configuration: "comedian" } }));
      expect(toComedian.statusCode).toBe(200);
      expect(toComedian.json()).toMatchObject({ id: "comedian", name: "Comedian" });
      expect((await get<Workflow[]>("/api/workflows")).body.some((w) => w.id === "comedian-set")).toBe(true);

      const toAcme = (await engine.app.inject({ method: "POST", url: "/api/configuration/switch", payload: { configuration: "acme" } }));
      expect(toAcme.statusCode).toBe(200);
      expect((await get<Workflow[]>("/api/workflows")).body.some((w) => w.id === "comedian-set")).toBe(false);
    } finally {
      await engine.close();
    }

    // A fixed configuration hides switch choices and refuses POST /api/configuration/switch with 403.
    const fixedDir = await mkdtemp(path.join(tmpdir(), "hs-conf-fixed-"));
    cleanup.push(fixedDir);
    await writeFile(
      path.join(fixedDir, "configuration.json"),
      JSON.stringify({ id: "acme-fixed", name: "Acme Fixed", look: "acme", projectKinds: ["tutorial"], fixed: true, parts: { workflows: ["find-moments"], steps: "all", presets: "all", producers: "all" } }),
    );
    const fixedEngine = await start(fixedDir);
    try {
      const conf = (await fixedEngine.get<{ fixed: boolean; available?: unknown }>("/api/configuration")).body;
      expect(conf.fixed).toBe(true);
      expect(conf.available).toBeUndefined();
      const denied = await fixedEngine.engine.app.inject({ method: "POST", url: "/api/configuration/switch", payload: { configuration: "everything" } });
      expect(denied.statusCode).toBe(403);
    } finally {
      await fixedEngine.engine.close();
    }
  });

  it("loads prompt, command, workflow and code steps from steps/, surfaces broken ones, and runs them (644)", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "hs-conf-steps-"));
    cleanup.push(dir);
    await mkdir(path.join(dir, "steps"));
    await mkdir(path.join(dir, "workflows"));
    await writeFile(
      path.join(dir, "configuration.json"),
      JSON.stringify({ id: "stepful", name: "Stepful", parts: { workflows: ["finish-shorts"], steps: ["render"], presets: "all", producers: "all" } }),
    );
    await writeFile(path.join(dir, "workflows", "mini.json"), JSON.stringify({ id: "mini", name: "Mini", nodes: [], inputs: {} }));

    const store = await mkdtemp(path.join(tmpdir(), "hs-store-steps-"));
    cleanup.push(store);
    const planFile = path.join(store, "claude-plan.json");
    const logFile = path.join(store, "claude.log");
    await writeFile(planFile, JSON.stringify([{ output: { text: "shortened line" } }]));
    const fakeClaude = path.resolve(import.meta.dirname, "fake-claude.mjs");

    const config = resolveConfig(
      { port: 80, store, producers: [], configuration: dir, agent: { command: fakeClaude, env: { FAKE_CLAUDE_PLAN: planFile, FAKE_CLAUDE_LOG: logFile, ANTHROPIC_API_KEY: "test" } } },
      store,
      { HOMESTUDIO_FFMPEG: "ffmpeg" },
    );
    const engine = await createEngine({ config, adapters: {}, commitOf: async () => null });
    try {
      // Drop one prompt step, one command step, one code step, one workflow step, and one broken JSON file.
      await writeFile(
        path.join(dir, "steps", "tighten.step.json"),
        JSON.stringify({ id: "custom:tighten", kind: "prompt", name: "Tighten copy", stage: "review", inputs: ["text"], outputs: ["text"], prompt: "Rewrite shorter: {{text}}" }),
      );
      await writeFile(
        path.join(dir, "steps", "tag-echo.step.json"),
        JSON.stringify({
          id: "custom:echo",
          kind: "command",
          name: "Echo tag",
          stage: "shape" in { glue: 1 } ? "glue" : "dress",
          inputs: ["text"],
          outputs: ["text"],
          command: process.execPath,
          args: ["-e", "process.stdout.write('OUT:' + process.argv[1])", "{{text}}"],
        }),
      );
      await writeFile(
        path.join(dir, "steps", "upper.step.mjs"),
        `export default { id: "custom:upper", name: "Upper code", inputs: ["text"], outputs: ["text"], run: async (inputs) => ({ text: { kind: "text", id: String(inputs.text.data?.text ?? inputs.text.id).toUpperCase(), data: { text: String(inputs.text.data?.text ?? inputs.text.id).toUpperCase() } } }) };\n`,
      );
      await writeFile(path.join(dir, "steps", "mini-step.step.json"), JSON.stringify({ id: "custom:mini", kind: "workflow", name: "Mini step", workflow: "mini" }));
      await writeFile(path.join(dir, "steps", "broken.step.json"), "{ not valid json");

      const reload = await engine.app.inject({ method: "POST", url: "/api/configuration/reload" });
      expect(reload.statusCode).toBe(200);

      const { nodes } = (await engine.app.inject({ method: "GET", url: "/api/nodes" })).json() as NodesAnswer;
      expect(nodes.find((n) => n.id === "custom:tighten")).toMatchObject({ from: "configuration", runs: { ok: true } });
      expect(nodes.find((n) => n.id === "custom:echo")).toMatchObject({ from: "configuration", runs: { ok: true } });
      expect(nodes.find((n) => n.id === "custom:upper")).toMatchObject({ from: "configuration", runs: { ok: true } });
      expect(nodes.find((n) => n.id === "custom:mini")).toMatchObject({ from: "configuration", runs: { ok: true } });
      expect(nodes.find((n) => n.id === "broken")).toMatchObject({ from: "configuration", runs: { ok: false, why: expect.stringMatching(/Invalid JSON/) } });

      // Save a workflow using prompt -> command -> code and run it end-to-end.
      const save = await engine.app.inject({
        method: "PUT",
        url: "/api/workflows/custom-chain",
        payload: {
          name: "Custom chain",
          inputs: { line: "text" },
          nodes: [
            { id: "p", node: "custom:tighten", from: { text: "line" } },
            { id: "c", node: "custom:echo", from: { text: "p.text" } },
            { id: "u", node: "custom:upper", from: { text: "c.text" } },
          ],
        },
      });
      expect(save.statusCode, save.body).toBe(200);

      const started = await engine.app.inject({
        method: "POST",
        url: "/api/workflows/custom-chain/run",
        payload: { input: { line: { kind: "text", id: "hello" } } },
      });
      expect(started.statusCode, started.body).toBe(202);
      const runId = (started.json() as { id: string }).id;

      let finished: { state: string; items: { node: string; state: string; outputs?: Record<string, { id: string; data?: { text?: string } }> }[] } | undefined;
      for (let i = 0; i < 60; i++) {
        finished = (await engine.app.inject({ method: "GET", url: `/api/workflow-runs/${runId}` })).json();
        if (finished!.state !== "running") break;
        await new Promise((r) => setTimeout(r, 50));
      }
      expect(finished?.state).toBe("done");
      expect(finished?.items.find((i) => i.node === "p")?.outputs?.text).toMatchObject({ data: { text: "shortened line" } });
      expect(finished?.items.find((i) => i.node === "c")?.outputs?.text).toMatchObject({ data: { text: "OUT:shortened line" } });
      expect(finished?.items.find((i) => i.node === "u")?.outputs?.text).toMatchObject({ data: { text: "OUT:SHORTENED LINE" } });
    } finally {
      await engine.close();
    }
  });

  it("saves workflows, run presets, and preps into the configuration folder so they travel to another store (645)", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "hs-conf-save-"));
    cleanup.push(dir);
    await writeFile(
      path.join(dir, "configuration.json"),
      JSON.stringify({ id: "portable", name: "Portable", parts: { workflows: ["find-moments"], steps: "all", presets: "all", producers: "all" } }),
    );

    const first = await start(dir);
    try {
      const saveWf = await first.engine.app.inject({
        method: "PUT",
        url: "/api/workflows/traveling-flow?where=configuration",
        payload: { name: "Traveling flow", tag: "finish", inputs: {}, nodes: [] },
      });
      expect(saveWf.statusCode, saveWf.body).toBe(200);
      expect(saveWf.json()).toMatchObject({ id: "traveling-flow", from: "configuration" });

      const savePresetRes = await first.engine.app.inject({
        method: "POST",
        url: "/api/workflows/find-moments/presets",
        payload: { name: "Portable pick", answers: { instructions: { kind: "text", id: "focus" } }, where: "configuration" },
      });
      expect(savePresetRes.statusCode, savePresetRes.body).toBe(201);

      const savePrepRes = await first.engine.app.inject({
        method: "PUT",
        url: "/api/preps/portable-prep?where=configuration",
        payload: { id: "portable-prep", name: "Portable prep", steps: [{ id: "words", capability: "words" }] },
      });
      expect(savePrepRes.statusCode, savePrepRes.body).toBe(200);
    } finally {
      await first.engine.close();
    }

    // A brand new store loading the same configuration sees all three; another configuration does not.
    const second = await start(dir);
    try {
      const workflows = (await second.get<Workflow[]>("/api/workflows")).body;
      expect(workflows.find((w) => w.id === "traveling-flow")).toMatchObject({ name: "Traveling flow", from: "configuration" });
      const form = (await second.get<{ presets: { id: string }[] }>("/api/workflows/find-moments/form")).body;
      expect(form.presets.some((p) => p.id === "portable-pick")).toBe(true);
      const preps = (await second.get<{ preps: { id: string }[] }>("/api/preps")).body;
      expect(preps.preps.some((p) => p.id === "portable-prep")).toBe(true);
    } finally {
      await second.engine.close();
    }

    const other = await start("acme");
    try {
      expect((await other.get("/api/workflows/traveling-flow")).status).toBe(404);
      const preps = (await other.get<{ preps: { id: string }[] }>("/api/preps")).body;
      expect(preps.preps.some((p) => p.id === "portable-prep")).toBe(false);
    } finally {
      await other.engine.close();
    }
  });

  it("exports a configuration to one file without keys and warns before importing command or code steps (647)", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "hs-conf-export-"));
    cleanup.push(dir);
    await mkdir(path.join(dir, "workflows"));
    await mkdir(path.join(dir, "steps"));
    await mkdir(path.join(dir, "brand-kits"));
    await writeFile(
      path.join(dir, "configuration.json"),
      JSON.stringify({ id: "handover", name: "Handover", look: "handover", parts: { workflows: ["finish-shorts"], steps: ["render"], presets: "all", producers: "all" } }),
    );
    await writeFile(path.join(dir, "workflows", "my-flow.json"), JSON.stringify({ id: "my-flow", name: "My flow", tag: "finish", inputs: {}, nodes: [] }));
    await writeFile(path.join(dir, "steps", "run-echo.step.json"), JSON.stringify({ id: "custom:hi", kind: "command", name: "Say hi", inputs: ["text"], outputs: ["text"], command: "echo", args: ["hi"] }));
    await writeFile(
      path.join(dir, "brand-kits", "handover.json"),
      JSON.stringify({ id: "handover", name: "Handover Look", colours: { background: "#0F172A", title: "#38BDF8", shadow: "#0F172A", text: "#F8FAFC" }, fonts: { display: "Space Grotesk", text: "DM Sans" } }),
    );

    // Write a fake YouTube credential secret into store1 to assert export never includes secrets.
    const store1 = await mkdtemp(path.join(tmpdir(), "hs-store-exp-"));
    cleanup.push(store1);
    await writeFile(path.join(store1, "youtube.json"), JSON.stringify({ access_token: "SECRET_OAUTH_TOKEN_XYZ" }));
    const cfg1 = resolveConfig({ port: 80, store: store1, producers: [], configuration: dir }, store1, { HOMESTUDIO_FFMPEG: "ffmpeg" });
    const eng1 = await createEngine({ config: cfg1, adapters: {}, commitOf: async () => null });
    let exportedText = "";
    try {
      const exp = await eng1.app.inject({ method: "GET", url: "/api/configuration/export" });
      expect(exp.statusCode).toBe(200);
      expect(exp.headers["content-disposition"]).toContain("handover.homestudio-configuration.json");
      exportedText = exp.body;
      expect(exportedText).not.toContain("SECRET_OAUTH_TOKEN_XYZ");
    } finally {
      await eng1.close();
    }

    const bundle = JSON.parse(exportedText);
    const clean = await start("acme");
    try {
      // First import warns without loading because it contains a command step.
      const warn = await clean.engine.app.inject({ method: "POST", url: "/api/configuration/import", payload: { bundle } });
      expect(warn.statusCode).toBe(200);
      expect(warn.json()).toMatchObject({
        imported: false,
        requiresConfirmation: true,
        riskySteps: [{ id: "custom:hi", name: "Say hi", kind: "command" }],
      });
      expect((await clean.get<{ id: string }>("/api/configuration")).body.id).toBe("acme");

      // Confirming unpacks, switches, and makes its workflow, step, and brand look live.
      const done = await clean.engine.app.inject({ method: "POST", url: "/api/configuration/import", payload: { bundle, confirm: true } });
      expect(done.statusCode, done.body).toBe(200);
      expect(done.json()).toMatchObject({ imported: true, requiresConfirmation: false, configuration: { id: "handover", name: "Handover" } });
      expect((await clean.get<Workflow[]>("/api/workflows")).body.some((w) => w.id === "my-flow")).toBe(true);
      expect((await clean.get<NodesAnswer>("/api/nodes")).body.nodes.some((n) => n.id === "custom:hi")).toBe(true);
      expect((await clean.get<{ brands: { id: string }[] }>("/api/brands")).body.brands.some((b) => b.id === "handover")).toBe(true);
    } finally {
      await clean.engine.close();
    }
  });
});
