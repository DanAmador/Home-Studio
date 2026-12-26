import { describe, expect, it } from "vitest";
import { childEnv } from "../src/agent/child-env";
import { cliArgs } from "../src/agent/claude-cli";
import { entriesOf, passPrompt, passTurn, toolWords, type Groups } from "../src/comment-pass";

/** The studio's "Work comments": the CLI's stream read into entries the owner reads as the pass goes. */

const line = (o: unknown) => JSON.stringify(o);

const session = { sessionId: "s", first: true, prompt: "Use the Agent tool.", cwd: "/app" };

describe("a comment pass's entries", () => {
  it("are the pass's words and tool calls, a group's own work under its label, and its report when it returns", () => {
    const groups: Groups = new Map();
    const at = "t";
    expect(entriesOf(line({ type: "assistant", parent_tool_use_id: null, message: { content: [{ type: "text", text: "Two comments need work." }, { type: "tool_use", id: "a1", name: "Agent", input: { description: "c4 on round1" } }] } }), groups, at).entries).toEqual([
      { at, who: "pass", kind: "text", text: "Two comments need work." },
      { at, who: "pass", kind: "tool", text: "Agent: c4 on round1" },
    ]);
    expect(entriesOf(line({ type: "assistant", parent_tool_use_id: "a1", message: { content: [{ type: "tool_use", id: "x", name: "mcp__homestudio__edit_scene_html", input: { name: "playtest", slot: "round1", answers: "c4" } }] } }), groups, at).entries).toEqual([
      { at, who: "c4 on round1", kind: "tool", text: "edit_scene_html (name playtest, slot round1)" },
    ]);
    expect(entriesOf(line({ type: "user", parent_tool_use_id: "a1", message: { content: [{ type: "tool_result", tool_use_id: "x", is_error: true, content: "out_of_scope" }] } }), groups, at).entries).toEqual([{ at, who: "c4 on round1", kind: "error", text: "out_of_scope" }]);
    expect(entriesOf(line({ type: "user", parent_tool_use_id: null, message: { content: [{ type: "tool_result", tool_use_id: "a1", content: [{ type: "text", text: "c4 answered." }] }] } }), groups, at).entries).toEqual([{ at, who: "c4 on round1", kind: "report", text: "c4 answered." }]);
  });

  it("end with the CLI's result and cost", () => {
    expect(entriesOf(line({ type: "result", subtype: "success", is_error: false, result: "All done.", total_cost_usd: 1.25 }), new Map()).result).toEqual({ ok: true, text: "All done.", costUsd: 1.25 });
    expect(entriesOf("not json", new Map()).entries).toEqual([]);
  });
});

describe("a pass's prompt and arguments", () => {
  it("are the command's instructions on the composition, run as subagents, through the engine's MCP", () => {
    const prompt = passPrompt("---\ndescription: x\n---\n\nWork `$ARGUMENTS`.", "playtest");
    expect(prompt.startsWith("Work `playtest`.")).toBe(true);
    expect(prompt).toContain("Agent tool");
    expect(passPrompt("Work `$ARGUMENTS`.", "playtest", false)).not.toContain("Agent tool");
    const args = cliArgs("sonnet", { ...session, ...passTurn("http://127.0.0.1:4710/mcp/compose") });
    // The prompt goes in on stdin, not the command line (cmd.exe's 8191 characters on Windows, 764).
    expect(args[0]).toBe("-p");
    expect(args.join(" ")).not.toContain("Agent tool");
    expect(args).toContain("stream-json");
    expect(args[args.indexOf("--mcp-config") + 1]).toContain("/mcp/compose?tools=studio,comments,scenes,cues,camera,sound,film,shots");
  });

  it("names shell commands and files plainly", () => {
    expect(toolWords("Bash", { command: "tools/arcade-test --mode EditMode" })).toBe("$ tools/arcade-test --mode EditMode");
    expect(toolWords("Edit", { file_path: "/x/Rooftop.cs" })).toBe("Edit /x/Rooftop.cs");
    expect(toolWords("mcp__homestudio__answer_comment", { name: "playtest", id: "c4", words: "Done." })).toBe('answer_comment (name playtest, id c4) "Done."');
  });
});

describe("a pass's rights", () => {
  const allowed = (args: string[]) => (args[args.indexOf("--allowedTools") + 1] ?? "").split(",");
  it("hold no shell or file tool unless the owner switched them on, and still reach the studio's tools", () => {
    const tools = allowed(cliArgs("sonnet", { ...session, ...passTurn("http://x/mcp/compose") }));
    for (const t of ["Bash", "Edit", "Write"]) expect(tools).not.toContain(t);
    expect(tools).toContain("mcp__homestudio__*");
    const own = cliArgs("sonnet", { ...session, ...passTurn("http://x/mcp/compose", true) });
    expect(allowed(own)).toEqual(expect.arrayContaining(["Bash", "Edit", "Write"]));
    expect(own).not.toContain("--disallowedTools");
  });
  it("get an environment without account keys, the whole one when the owner allowed it", () => {
    const env = { PATH: "/bin", HOME: "/h", CLAUDE_CONFIG_DIR: "/c", ANTHROPIC_API_KEY: "k", HUBSPOT_TOKEN: "t", AWS_SECRET_ACCESS_KEY: "s", GITHUB_TOKEN: "g" };
    expect(childEnv({ from: env, whole: passTurn("http://x").unrestricted })).toEqual({ PATH: "/bin", HOME: "/h" });
    expect(childEnv({ from: env, whole: passTurn("http://x", true).unrestricted })).toEqual(env);
  });
});
