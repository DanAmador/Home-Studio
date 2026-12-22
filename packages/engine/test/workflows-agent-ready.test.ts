import { chmod, mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { withPreset, type AgentsView, type ProgramsView, type Workflow, type WorkflowForm, type WorkflowValues } from "@homestudio/contract/api";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import { makeStore, UNITY } from "./fixtures";

const NO_AI_AGENT = "Find clips needs an AI agent: install Claude Code, Codex or Antigravity";

/**
 * Find clips readiness (755): `/api/programs` answers the engine's programs check, and `POST /api/workflows/find-moments/run`
 * refuses with 409 and a plain reason when no AI agent is installed or when Claude is installed but signed out.
 */

const engines: Engine[] = [];
afterEach(async () => {
  while (engines.length) await engines.pop()!.close();
});

async function makeTempDir(prefix: string): Promise<string> {
  return realpath(await mkdtemp(path.join(tmpdir(), prefix)));
}

/** Installs an executable stub named `name` in `bin` so `scanAgents` / `defaultAgent` finds it on PATH. */
async function installStub(bin: string, name: string): Promise<string> {
  const file = path.join(bin, process.platform === "win32" ? `${name}.cmd` : name);
  await writeFile(file, process.platform === "win32" ? "@echo off\r\n" : "#!/bin/sh\nexit 0\n");
  if (process.platform !== "win32") await chmod(file, 0o755);
  return file;
}

describe("Find clips pre-run agent check (755)", () => {
  it("refuses Find clips with 409 and a plain reason when Claude is signed out, and exposes /api/programs", async () => {
    const root = await makeTempDir("homestudio-755-");
    const home = path.join(root, "home");
    const bin = path.join(root, "bin");
    const store = await makeStore();
    await mkdir(home, { recursive: true });
    await mkdir(bin, { recursive: true });
    const claude = await installStub(bin, "claude");
    const env = { PATH: bin };
    const config = resolveConfig({ store, producers: [], agent: { command: claude } }, root, env);
    const engine = await createEngine({
      config,
      adapters: UNITY,
      commitOf: async () => null,
      agentScan: { home, env },
    });
    engines.push(engine);

    const host = { host: `127.0.0.1:${config.port}` };
    const programsRes = await engine.app.inject({ method: "GET", url: "/api/programs", headers: host });
    expect(programsRes.statusCode).toBe(200);
    const programsBody = programsRes.json<ProgramsView>();
    expect(programsBody.programs.some((p) => p.id === "ffmpeg")).toBe(true);

    const agentsRes = await engine.app.inject({ method: "GET", url: "/api/agents", headers: host });
    expect(agentsRes.statusCode).toBe(200);
    const agentsBody = agentsRes.json<AgentsView>();
    expect(agentsBody.agents).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: "claude", signedIn: false, running: true })]),
    );

    const runRes = await engine.app.inject({
      method: "POST",
      url: "/api/workflows/find-moments/run",
      headers: host,
      payload: { input: { recording: { kind: "recording", id: "inbox/set.mp4" } } },
    });
    expect(runRes.statusCode).toBe(409);
    const body = runRes.json<{ error: string; message: string }>();
    expect(body.error).toBe("conflict");
    expect(body.message).toBe("Claude Code is not signed in. Sign in to it in Settings.");
  });

  it("refuses Find clips with 409 and the missing-agent reason when no AI agent is installed", async () => {
    const root = await makeTempDir("homestudio-755-none-");
    const home = path.join(root, "home");
    const bin = path.join(root, "empty-bin");
    const store = await makeStore();
    await mkdir(home, { recursive: true });
    await mkdir(bin, { recursive: true });
    const env = { PATH: bin };
    const config = resolveConfig({ store, producers: [] }, root, env);
    expect(config.agent).toBeNull();
    const engine = await createEngine({
      config,
      adapters: UNITY,
      commitOf: async () => null,
      agentScan: { home, env },
    });
    engines.push(engine);

    const host = { host: `127.0.0.1:${config.port}` };
    const agentsRes = await engine.app.inject({ method: "GET", url: "/api/agents", headers: host });
    expect(agentsRes.statusCode).toBe(200);
    expect(agentsRes.json<AgentsView>().agents).toEqual([]);

    const runRes = await engine.app.inject({
      method: "POST",
      url: "/api/workflows/find-moments/run",
      headers: host,
      payload: { input: { recording: { kind: "recording", id: "inbox/set.mp4" } } },
    });
    expect(runRes.statusCode).toBe(409);
    const body = runRes.json<{ error: string; message: string }>();
    expect(body.error).toBe("conflict");
    expect(body.message).toBe(NO_AI_AGENT);
  });
});

/** An engine on a made-up home and PATH: `installed` are stubs that note the arguments they were started with; `running` is the one it starts with. */
async function engineWith({ installed = [], running }: { installed?: string[]; running?: string } = {}) {
  const root = await makeTempDir("homestudio-755-form-");
  const home = path.join(root, "home");
  const bin = path.join(root, "bin");
  await mkdir(home, { recursive: true });
  await mkdir(bin, { recursive: true });
  const started = path.join(root, "started.txt");
  const commands: Record<string, string> = {};
  for (const name of installed) {
    commands[name] = await installStub(bin, name);
    if (process.platform !== "win32") await writeFile(commands[name], `#!/bin/sh\necho "${name} $*" > "${started}"\n`);
  }
  const env = { PATH: bin };
  const config = resolveConfig({ store: await makeStore(), producers: [], ...(running ? { agent: { command: commands[running] } } : {}) }, root, env);
  const engine = await createEngine({ config, adapters: UNITY, commitOf: async () => null, agentScan: { home, env } });
  engines.push(engine);
  const headers = { host: `127.0.0.1:${config.port}` };
  const get = async <T>(url: string): Promise<T> => {
    const res = await engine.app.inject({ method: "GET", url, headers });
    expect(res.statusCode, url).toBe(200);
    return res.json<T>();
  };
  const post = (url: string, payload: object) => engine.app.inject({ method: "POST", url, headers, payload });
  return { get, post, started };
}

const formPath = (id: string, preset?: string) => `/api/workflows/${id}/form${preset ? `?preset=${preset}` : ""}`;

/** One made-up value for each input, enough for a run to be checked and started. */
const inputFor = (workflow: Workflow): WorkflowValues =>
  Object.fromEntries(Object.entries(workflow.inputs ?? {}).map(([name, kind]) => [name, { kind, id: kind === "text" ? "de" : "inbox/set.mp4" }])) as WorkflowValues;

describe("the run form says what the run endpoint would (755)", () => {
  it("agrees with the 409 for every shipped workflow and preset, the prep ones included", async () => {
    const { get, post } = await engineWith();
    const asks: string[] = [];
    const quiet: string[] = [];
    for (const w of await get<Workflow[]>("/api/workflows")) {
      for (const preset of [undefined, ...(w.presets ?? []).map((p) => p.id)]) {
        const name = preset ? `${w.id}:${preset}` : w.id;
        const { agent } = await get<WorkflowForm>(formPath(w.id, preset));
        const res = await post(`/api/workflows/${w.id}/run`, { input: inputFor(withPreset(w, preset) ?? w), ...(preset ? { preset } : {}) });
        const refused = res.statusCode === 409 ? res.json<{ message: string }>().message : null;
        // Refused for something else (400), it would say nothing of the agent.
        expect(res.statusCode, `${name}: ${res.body}`).not.toBe(400);
        expect(agent, name).toBe(refused);
        (agent ? asks : quiet).push(name);
      }
    }
    expect(asks).toEqual(
      expect.arrayContaining([
        "find-moments:stand-up",
        "find-moments-in-a-gig:stand-up",
        "prep-a-recording:standup-set",
        "prep-a-recording:improv-scenes",
        "prep-a-recording:advice-panel",
        "prep-a-recording:podcast-topics",
        "prep-standup-set",
        "prep-improv-scenes",
        "prep-advice-panel",
        "prep-podcast",
      ]),
    );
    expect(quiet).toEqual(expect.arrayContaining(["prep-a-recording:just-the-words", "check-a-clip", "sync-takes"]));
  });

  it("names the workflow and the way out: pick Antigravity, or sign in", async () => {
    const agy = await engineWith({ installed: ["agy"] });
    expect((await agy.get<WorkflowForm>(formPath("find-moments", "stand-up"))).agent).toBe("Find clips needs an AI agent: pick Antigravity in Settings");
    const none = await engineWith();
    expect((await none.get<WorkflowForm>(formPath("prep-a-recording", "standup-set"))).agent).toMatch(/^Prep a recording needs an AI agent: install Claude Code, Codex or Antigravity$/);
  });

  // Starts a stub, never a real sign-in; a Windows stub writes nothing to read back.
  it.skipIf(process.platform === "win32")("opens the sign-in of an agent it found, and only of one it found", async () => {
    const { post, started } = await engineWith({ installed: ["claude"], running: "claude" });
    const res = await post("/api/agents/signin", { id: "claude" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ message: "Opened Claude Code sign-in. Finish in your browser, then come back here." });
    await expect.poll(() => readFile(started, "utf8").catch(() => "")).toBe("claude auth login\n");
    expect((await post("/api/agents/signin", { id: "codex" })).statusCode).toBe(404);
  });

  /** What ProjectView.agent.test.tsx feeds the page. Record it again after a change here: `RECORD=1 npx vitest run test/workflows-agent-ready.test.ts`. */
  // Recorded on a Mac, whose own programs find the sounds and the people; another system answers with other nodes, so it has nothing to compare.
  it.runIf(process.platform === "darwin")("answers what the page's test was recorded from", async () => {
    const file = path.join(import.meta.dirname, "../../ui/src/views/fixtures/engine-run-forms.json");
    const forms = [formPath("find-moments", "stand-up"), formPath("find-moments-in-a-gig", "stand-up"), formPath("check-a-clip"), formPath("prep-a-recording"), formPath("prep-a-recording", "standup-set"), formPath("prep-a-recording", "just-the-words")];
    const answers: Record<string, unknown> = {};
    const setups = { none: {}, antigravity: { installed: ["agy"] }, signedOut: { installed: ["claude"], running: "claude" } };
    for (const [name, setup] of Object.entries(setups)) {
      const { get } = await engineWith(setup);
      const { agents } = await get<AgentsView>("/api/agents");
      const recorded: Record<string, unknown> = { "/api/agents": { agents: agents.map((a) => ({ ...a, command: `/usr/local/bin/${a.kind}` })) } };
      for (const url of forms) recorded[url] = await get(url);
      answers[name] = recorded;
      if (name === "none") answers.prep = (await get<Workflow[]>("/api/workflows")).find((w) => w.id === "prep-a-recording");
    }
    if (process.env.RECORD) await writeFile(file, `${JSON.stringify(answers, null, 2)}\n`);
    expect(answers).toEqual(JSON.parse(await readFile(file, "utf8")));
  });
});
