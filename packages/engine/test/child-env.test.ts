import { describe, expect, it } from "vitest";
import { ALLOWED_TOOLS, DENIED_INSTALLS, DENIED_READS, cliArgs } from "../src/agent/claude-cli";
import { CLAUDE_SIGN_IN, SECRET_NAME, childEnv } from "../src/agent/child-env";
import { COMPOSE_TOOLS } from "../src/agent/compose";

const engineEnv: NodeJS.ProcessEnv = {
  PATH: "/usr/bin",
  HOME: "/home/x",
  HOMESTUDIO_YOUTUBE_CLIENT_SECRET: "s3cret",
  HOMESTUDIO_YOUTUBE_CLIENT_ID: "id",
  ANTHROPIC_API_KEY: "sk-ant",
  GITHUB_TOKEN: "ghp",
  AWS_SECRET_ACCESS_KEY: "aws",
};

describe("childEnv", () => {
  it("holds the base and no secret, printed", () => {
    const env = childEnv({ from: engineEnv });
    expect(env).toEqual({ PATH: "/usr/bin", HOME: "/home/x" });
    const printed = JSON.stringify(env);
    expect(printed).not.toMatch(/s3cret|sk-ant|ghp|aws/);
    expect(Object.keys(env).filter((n) => SECRET_NAME.test(n))).toEqual([]);
  });
  it("hands the Claude sign-in only when asked, and the owner's own extras as they are", () => {
    expect(childEnv({ from: engineEnv, pass: CLAUDE_SIGN_IN, extra: { CLAUDE_CONFIG_DIR: "/c" } })).toEqual({ PATH: "/usr/bin", HOME: "/home/x", ANTHROPIC_API_KEY: "sk-ant", CLAUDE_CONFIG_DIR: "/c" });
  });
});

describe("a session's reads", () => {
  const turn = { sessionId: "s", first: true, prompt: "p", cwd: "/store/compositions/a", mcpUrl: "http://x/mcp" };
  const flag = (a: string[], n: string) => a[a.indexOf(n) + 1]!;
  it("allows its own folder and the library's, and refuses the keys file and the settings", () => {
    const args = cliArgs("m", { ...turn, readRoots: ["/lib/a"] });
    expect(flag(args, "--allowedTools").split(",")).toEqual([...ALLOWED_TOOLS, "Read(//lib/a/**)"]);
    const denied = flag(args, "--disallowedTools").split(",");
    for (const rule of ["Read(//**/connections/**)", "Read(//**/homestudio.config*.json)", "Read(//**/.env)", "Read(~/.claude/**)", "Read(//**/settings.json)"]) expect(denied).toContain(rule);
    expect(flag(args, "--allowedTools")).not.toMatch(/(^|,)(Read|Grep|Glob)(,|$)/);
  });
  it("keeps the denies and the installs denied for a caller's own tool list, compose's included", () => {
    const args = cliArgs("m", { ...turn, tools: { allowed: COMPOSE_TOOLS.allowed, denied: ["NotebookEdit"] } });
    const denied = flag(args, "--disallowedTools").split(",");
    for (const rule of [...DENIED_READS, ...DENIED_INSTALLS]) expect(denied).toContain(rule);
    expect(denied).toContain("Bash(npm:*)");
    expect(COMPOSE_TOOLS.allowed).not.toContain("Read");
  });
});
