import { chmod, mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentsView } from "@homestudio/contract/api";
import { AgyCli } from "../src/agent/agy-cli";
import { agentIdOf, chooseAgent, listAgents } from "../src/agent/choose";
import { ClaudeCli } from "../src/agent/claude-cli";
import { CodexCli } from "../src/agent/codex-cli";
import { createAgentSessions } from "../src/agent/create-agent";
import { AGY_CAVEAT, defaultAgent, scanAgents } from "../src/agent/scan";
import { loadConfig, resolveConfig } from "../src/config";
import { createEngine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

/** The agents on a machine (777), told from fake home folders and fake programs on a fake PATH. Nothing of this machine's is read. */

let home: string;
let bin: string;
let env: NodeJS.ProcessEnv;
const scan = () => ({ home, env });

const install = async (...names: string[]) => {
  for (const name of names) {
    const file = path.join(bin, process.platform === "win32" ? `${name}.cmd` : name);
    await writeFile(file, "");
    await chmod(file, 0o755);
  }
};
const put = async (file: string, body: unknown) => {
  await mkdir(path.dirname(path.join(home, file)), { recursive: true });
  await writeFile(path.join(home, file), JSON.stringify(body));
};
const settingsFile = async (body: unknown) => {
  await put("studio/homestudio.config.json", body);
  return path.join(home, "studio/homestudio.config.json");
};

beforeEach(async () => {
  home = await realpath(await mkdtemp(path.join(tmpdir(), "homestudio-agents-")));
  bin = path.join(home, "bin");
  await mkdir(bin);
  env = { PATH: bin, PATHEXT: ".CMD;.EXE" };
});
afterEach(() => vi.unstubAllEnvs());

/** Claude Code with two accounts, Codex with its own list of models, and Antigravity. */
async function everything() {
  await install("claude", "codex", "agy");
  await put(".claude.json", { oauthAccount: { emailAddress: "a@example.com" } });
  await put(".claude-work/.claude.json", { oauthAccount: { emailAddress: "b@example.com" } });
  await put(".claude-empty/settings.json", {});
  await put(".codex/auth.json", {});
  const model = (slug: string, priority: number, over = {}) => ({ slug, priority, visibility: "list", ...over });
  await put(".codex/models_cache.json", { models: [model("gpt-8-luna", 3), model("gpt-8-astra", 1), model("gpt-9-astra", 0, { visibility: "hide" }), model("gpt-7-astra", 4), model("gpt-8.1-sol", 2)] });
}

describe("the scan", () => {
  it("finds Claude's accounts, Codex and agy, each with its models per tier", async () => {
    await everything();
    const found = scanAgents(scan());
    expect(found.map((a) => [a.id, a.kind, a.name, a.signedIn, a.models])).toEqual([
      ["claude", "claude", "Claude Code", true, { haiku: "haiku", sonnet: "sonnet", opus: "opus" }],
      ["claude-work", "claude", "Claude Code (work)", true, { haiku: "haiku", sonnet: "sonnet", opus: "opus" }],
      ["codex", "codex", "Codex", true, { haiku: "gpt-8-luna", sonnet: "gpt-8.1-sol", opus: "gpt-8-astra" }],
      ["agy", "agy", "Antigravity", null, { haiku: expect.any(String), sonnet: expect.any(String), opus: expect.any(String) }],
    ]);
    expect(found.at(-1)!.note).toBe(AGY_CAVEAT);
  });

  it("counts only an installed program, and says when one isn't signed in", async () => {
    await put(".claude.json", { oauthAccount: {} });
    expect(scanAgents(scan())).toEqual([]);
    await install("codex");
    expect(scanAgents(scan())).toMatchObject([{ id: "codex", signedIn: false, note: "Not signed in." }]);
  });

  it("uses the signed-in one while none is chosen, never Antigravity or a named account by itself", async () => {
    await install("agy");
    expect(defaultAgent(scan())).toBeNull();
    await install("claude", "codex");
    await put(".claude-work/.claude.json", { oauthAccount: {} });
    expect(defaultAgent(scan())!.id).toBe("claude");
    await put(".codex/auth.json", {});
    expect(defaultAgent(scan())!.id).toBe("codex");
  });
});

describe("the agent the settings name", () => {
  it("runs on the matching session, on its account and its middle model", async () => {
    await everything();
    const file = await settingsFile({ port: 4999, producers: [], agent: { timeoutMs: 5000 }, mine: { kept: true } });
    const sessionOf = async (id: string) => {
      const view = await chooseAgent(file, id, null, scan());
      expect(view.agents.filter((a) => a.chosen).map((a) => a.id)).toEqual([id]);
      const agent = (await loadConfig({ HOMESTUDIO_CONFIG: file })).agent!;
      expect(agentIdOf(agent, home)).toBe(id);
      return { session: createAgentSessions(agent), agent };
    };
    const codex = await sessionOf("codex");
    expect(codex.session).toBeInstanceOf(CodexCli);
    const work = await sessionOf("claude-work");
    expect(work.session).toBeInstanceOf(ClaudeCli);
    expect(work.agent).toMatchObject({ model: "sonnet", timeoutMs: 5000, env: { CLAUDE_CONFIG_DIR: path.join(home, ".claude-work") } });
    const agy = await sessionOf("agy");
    expect(agy.session).toBeInstanceOf(AgyCli);
    expect(agy.agent.env).toEqual({});
    expect((await sessionOf("claude")).session).toBeInstanceOf(ClaudeCli);
    // What else the file says is kept.
    expect(JSON.parse(await readFile(file, "utf8"))).toMatchObject({ port: 4999, mine: { kept: true }, agent: { timeoutMs: 5000 } });
  });

  it("keeps a model only while the agent is the same kind, and refuses an agent that isn't there", async () => {
    await everything();
    const file = await settingsFile({ agent: { command: "/x/claude", model: "opus" } });
    await chooseAgent(file, "claude-work", null, scan());
    expect(JSON.parse(await readFile(file, "utf8")).agent.model).toBe("opus");
    await chooseAgent(file, "codex", null, scan());
    expect(JSON.parse(await readFile(file, "utf8")).agent).toEqual({ command: expect.stringContaining("codex") });
    await expect(chooseAgent(file, "/bin/sh", null, scan())).rejects.toMatchObject({ status: 404 });
    await expect(chooseAgent(undefined, "codex", null, scan())).rejects.toMatchObject({ status: 409 });
  });

  it("is listed when the scan doesn't find it, and a tier's name is that agent's own model", async () => {
    const running = resolveConfig({ producers: [], agent: { command: "/opt/codex", model: "opus", env: { CODEX_HOME: path.join(home, ".codex-x") } } }, "/r").agent!;
    expect(running.model).toBe("gpt-6.3-astra");
    expect((await listAgents(undefined, running, scan())).agents).toMatchObject([{ id: "codex-x", kind: "codex", chosen: true, running: true }]);
  });
});

describe("/api/agents", () => {
  it("lists each installed agent with its models per tier, and keeps a choice for the next start", async () => {
    await everything();
    const made = await makeProducer();
    const file = await settingsFile({ port: 80, store: await makeStore(), producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }], agent: { command: path.join(bin, "claude") } });
    // The route scans the machine it runs on: this process's home and PATH are the fake ones while it does.
    for (const [name, value] of Object.entries({ HOME: home, USERPROFILE: home, PATH: bin })) vi.stubEnv(name, value);
    const engine = await createEngine({ config: await loadConfig({ HOMESTUDIO_CONFIG: file, HOMESTUDIO_FFMPEG: "homestudio-no-such-ffmpeg" }), adapters: { fake: { create: () => new FakeProducer({ active: 0, peak: 0, log: [] }, "t") } }, commitOf: async () => null });
    try {
      const listed = (await engine.app.inject({ url: "/api/agents" })).json() as AgentsView;
      expect(listed.agents.map((a) => [a.id, a.chosen, a.running])).toEqual([["claude", true, true], ["claude-work", false, false], ["codex", false, false], ["agy", false, false]]);
      expect(listed.agents[2]!.models).toEqual({ haiku: "gpt-8-luna", sonnet: "gpt-8.1-sol", opus: "gpt-8-astra" });
      const chosen = (await engine.app.inject({ method: "POST", url: "/api/agents", payload: { id: "codex" } })).json() as AgentsView;
      expect(chosen.agents.map((a) => [a.id, a.chosen, a.running]).slice(0, 3)).toEqual([["claude", false, true], ["claude-work", false, false], ["codex", true, false]]);
      expect((await engine.app.inject({ method: "POST", url: "/api/agents", payload: { id: "nope" } })).statusCode).toBe(404);
      expect((await engine.app.inject({ method: "POST", url: "/api/agents", payload: { id: "codex", command: "/bin/sh" } })).statusCode).not.toBe(500);
    } finally {
      await engine.close();
    }
  });
});
