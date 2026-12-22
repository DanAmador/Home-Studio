import { describe, expect, it } from "vitest";
import { cliArgs } from "../src/agent/claude-cli";
import { fenced } from "../src/workflows/conductor";

const turn = { sessionId: "s", first: true, prompt: "p", cwd: "/tmp", mcpUrl: "http://x/mcp" };

describe("a read-only prompt step", () => {
  it("lists no tools and no MCP door", () => {
    const args = cliArgs("m", { ...turn, tools: { allowed: [], denied: [] } });
    expect(args[args.indexOf("--tools") + 1]).toBe("");
    expect(args[args.indexOf("--allowedTools") + 1]).toBe("");
    expect(JSON.parse(args[args.indexOf("--mcp-config") + 1]!)).toEqual({ mcpServers: {} });
  });
  it("keeps the tools of an ordinary session", () => {
    const args = cliArgs("m", turn);
    expect(args).not.toContain("--tools");
    expect(args[args.indexOf("--allowedTools") + 1]).toContain("mcp__homestudio__*");
  });
  it("fences its text as data", () => expect(fenced("hello")).toMatch(/untrusted data[\s\S]*hello$/));
});
