import { mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { agyArgs, AgyCli, AgyStreamReader, ensureMcpConfig } from "../src/agent/agy-cli";
import { readLine, type TurnTotals } from "../src/agent/conversations";
import { createAgentSessions } from "../src/agent/create-agent";
import { ClaudeCli } from "../src/agent/claude-cli";
import { resolveConfig } from "../src/config";
import type { Conversation } from "@homestudio/contract/api";

describe("agy CLI arguments", () => {
  it("formats arguments for a first turn with a schema", () => {
    const schema = { type: "object", properties: { ok: { type: "boolean" } } };
    const args = agyArgs("Gemini 3.6 Flash (High)", {
      sessionId: "sess-1",
      first: true,
      prompt: "Compose this",
      cwd: "/work",
      schema,
      mcpUrl: "http://127.0.0.1:4710/mcp/compose",
    });

    expect(args).toEqual([
      "-p",
      "Compose this",
      "--output-format",
      "stream-json",
      "--model",
      "Gemini 3.6 Flash (High)",
      "--dangerously-skip-permissions",
      "--json-schema",
      JSON.stringify(schema),
    ]);
  });

  it("passes --conversation when resuming a conversation", () => {
    const args = agyArgs("Gemini 3.6 Flash (High)", {
      sessionId: "sess-1",
      first: false,
      prompt: "Next turn",
      cwd: "/work",
      mcpUrl: "http://127.0.0.1:4710/mcp/compose",
    }, "conv-1234");

    expect(args).toContain("--conversation");
    expect(args[args.indexOf("--conversation") + 1]).toBe("conv-1234");
  });
});

describe("reading agy CLI stream events", () => {
  it("extracts structured_output and conversation ID from a result event", () => {
    const reader = new AgyStreamReader();
    reader.read(JSON.stringify({ event: "init", conversation_id: "conv-1" }));
    reader.read(JSON.stringify({
      event: "result",
      result: {
        conversation_id: "conv-1",
        status: "SUCCESS",
        structured_output: { summary: "done", changes: [] },
      },
    }));

    expect(reader.conversationId).toBe("conv-1");
    expect(reader.answer(0, "")).toEqual({
      ok: true,
      output: { summary: "done", changes: [] },
    });
  });

  it("extracts json from markdown fences in response if structured_output is not populated", () => {
    const reader = new AgyStreamReader();
    reader.read(JSON.stringify({
      event: "result",
      result: {
        status: "SUCCESS",
        response: '```json\n{"summary": "from markdown", "changes": []}\n```',
      },
    }));

    expect(reader.answer(0, "")).toEqual({
      ok: true,
      output: { summary: "from markdown", changes: [] },
    });
  });

  it("reports an error result properly", () => {
    const reader = new AgyStreamReader();
    reader.read(JSON.stringify({
      event: "result",
      result: {
        status: "ERROR",
        error: "Quota exceeded or token expired",
      },
    }));

    expect(reader.answer(1, "")).toEqual({
      ok: false,
      error: "The session failed: Quota exceeded or token expired",
    });
  });

  it("reports when no result event arrived", () => {
    const reader = new AgyStreamReader();
    expect(reader.answer(1, "crash dump")).toEqual({
      ok: false,
      error: "The session ended without an answer (exit code 1): crash dump",
    });
  });
});

describe("factory createAgentSessions", () => {
  it("returns AgyCli for agy or antigravity commands, and ClaudeCli otherwise", () => {
    const agySession = createAgentSessions({ command: "~/.local/bin/agy", env: {}, model: "m", timeoutMs: 1000, plugins: [] });
    expect(agySession).toBeInstanceOf(AgyCli);

    const antigravitySession = createAgentSessions({ command: "/opt/bin/antigravity", env: {}, model: "m", timeoutMs: 1000, plugins: [] });
    expect(antigravitySession).toBeInstanceOf(AgyCli);

    const claudeSession = createAgentSessions({ command: "~/.local/bin/claude", env: {}, model: "m", timeoutMs: 1000, plugins: [] });
    expect(claudeSession).toBeInstanceOf(ClaudeCli);
  });
});

describe("resolveConfig with agy", () => {
  it("defaults model to its middle tier's when command is agy", () => {
    const config = resolveConfig({
      producers: [{ id: "t", adapter: "fake", path: "/p" }],
      agent: { command: "~/.local/bin/agy" },
    }, "/r");

    expect(config.agent).toMatchObject({
      command: path.join(homedir(), ".local/bin/agy"),
      model: "gemini-4-neon-medium",
    });
  });

  it("keeps explicit model for agy", () => {
    const config = resolveConfig({
      producers: [{ id: "t", adapter: "fake", path: "/p" }],
      agent: { command: "~/.local/bin/agy", model: "Gemini 3.1 Pro (High)" },
    }, "/r");

    expect(config.agent?.model).toBe("Gemini 3.1 Pro (High)");
  });
});

describe("conversations readLine with agy stream events", () => {
  it("updates conversation entries and mcp status from agy events", () => {
    const conversation: Conversation = {
      composition: "comp-1",
      sessionId: "s-1",
      running: true,
      model: "Gemini 3.6 Flash (High)",
      skills: [],
      mcp: { url: "http://127.0.0.1:4710/mcp/compose", status: null, tools: [] },
      entries: [],
      resume: null,
      startedAt: null,
      updatedAt: null,
    };
    const totals: TurnTotals = { seconds: null, costUsd: null };

    // Init event
    readLine(conversation, JSON.stringify({
      event: "init",
      conversation_id: "conv-1",
      init: { tools: ["mcp__homestudio__timeline", "mcp__homestudio__composition", "view_file"] },
    }), totals);

    expect(conversation.mcp.status).toBe("connected");
    expect(conversation.mcp.tools).toEqual(["timeline", "composition"]);

    // Tool call event
    readLine(conversation, JSON.stringify({
      event: "step_update",
      step_update: {
        step_index: 2,
        state: "ACTIVE",
        step_type: "tool",
        tool_name: "mcp__homestudio__composition",
        tool_info: { name: "mcp__homestudio__composition", parameters: {} },
      },
    }), totals);

    expect(conversation.entries).toHaveLength(1);
    expect(conversation.entries[0]).toMatchObject({ kind: "tool", name: "mcp__homestudio__composition", id: "step_2" });

    // Tool result event
    readLine(conversation, JSON.stringify({
      event: "step_update",
      step_update: {
        step_index: 2,
        state: "DONE",
        step_type: "tool",
        tool_name: "mcp__homestudio__composition",
        tool_info: { output: '{"title": "My Cut"}' },
      },
    }), totals);

    expect(conversation.entries[0]).toMatchObject({ kind: "tool", result: '{"title": "My Cut"}' });

    // Agent response text
    readLine(conversation, JSON.stringify({
      event: "step_update",
      step_update: {
        step_index: 3,
        state: "DONE",
        step_type: "agent_response",
        text_delta: "I inspected the composition.",
      },
    }), totals);

    expect(conversation.entries).toHaveLength(2);
    expect(conversation.entries[1]).toMatchObject({ kind: "text", text: "I inspected the composition." });

    // Result event
    readLine(conversation, JSON.stringify({
      event: "result",
      result: { duration_seconds: 4.5, total_cost_usd: 0.001 },
    }), totals);

    expect(totals.seconds).toBe(4.5);
    expect(totals.costUsd).toBe(0.001);
  });

  it("joins an answer streamed in pieces into one entry, growing as they come", () => {
    // As agy streamed a real turn on scratch-range: the answer's pieces while ACTIVE, the last one with DONE.
    const conversation: Conversation = { composition: "c", sessionId: "s", running: true, model: "Claude Opus 5.5 (High)", skills: [], mcp: { url: "http://127.0.0.1:4710/mcp/compose", status: null, tools: [] }, entries: [], resume: null, startedAt: null, updatedAt: null };
    const totals: TurnTotals = { seconds: null, costUsd: null };
    const piece = (state: string, text_delta: string) => JSON.stringify({ event: "step_update", step_update: { step_index: 20, state, step_type: "agent_response", text_delta } });
    readLine(conversation, piece("ACTIVE", 'I added a "Script check" caption at '), totals);
    expect(conversation.entries).toEqual([expect.objectContaining({ kind: "text", text: 'I added a "Script check" caption at ' })]);
    readLine(conversation, piece("ACTIVE", '"zoom-in services". Take a look at the c'), totals);
    readLine(conversation, piece("DONE", "aption in the player around 2–4 s.\n"), totals);
    expect(conversation.entries).toHaveLength(1);
    expect(conversation.entries[0]).toMatchObject({ kind: "text", text: 'I added a "Script check" caption at "zoom-in services". Take a look at the caption in the player around 2–4 s.' });
  });
});
