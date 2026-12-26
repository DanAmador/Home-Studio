#!/usr/bin/env node
// A stand-in for the Codex CLI, so no test calls Codex. It prints the lines of codex-stream.jsonl (a real `codex exec --json`
// turn's, with the paths replaced), its last words the ones a test planned.
//
// FAKE_CODEX_PLAN: a JSON file, a list of { when, say }: the first whose `when` is in the prompt answers with `say`.
//   { when, fail } ends the turn as a spent account's does.
//   { when, comments, say } first answers every open comment of the composition `comments` through the MCP server it was given.
// FAKE_CODEX_LOG: each call's args, prompt, cwd and CODEX_HOME are appended to it as a JSON line.
import { appendFileSync, readFileSync } from "node:fs";

let prompt = "";
for await (const chunk of process.stdin) prompt += chunk;
const args = process.argv.slice(2);
if (args[0] !== "exec" || !args.includes("--json") || args.at(-1) !== "-") {
  console.error(`error: unexpected arguments: ${args.join(" ")}`);
  process.exit(2);
}
appendFileSync(process.env.FAKE_CODEX_LOG, `${JSON.stringify({ args, prompt, cwd: process.cwd(), home: process.env.CODEX_HOME ?? null })}\n`);
const step = JSON.parse(readFileSync(process.env.FAKE_CODEX_PLAN, "utf8")).find((s) => prompt.includes(s.when));
const lines = readFileSync(new URL("./codex-stream.jsonl", import.meta.url), "utf8").trim().split("\n");
if (!step || step.fail) {
  const message = step?.fail ?? "the test planned no answer for this prompt";
  for (const line of [...lines.slice(0, 2), JSON.stringify({ type: "error", message }), JSON.stringify({ type: "turn.failed", error: { message } })]) console.log(line);
  process.exit(1);
}
if (step.comments) {
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { StreamableHTTPClientTransport } = await import("@modelcontextprotocol/sdk/client/streamableHttp.js");
  const client = new Client({ name: "fake-codex", version: "0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(args.find((a) => a.startsWith("mcp_servers.homestudio.url=")).slice("mcp_servers.homestudio.url=".length))));
  const [started, completed] = lines.slice(4, 6).map((l) => JSON.parse(l));
  let n = 100;
  const call = async (tool, input) => {
    const item = { id: `item_${n++}`, tool, arguments: input };
    console.log(JSON.stringify({ ...started, item: { ...started.item, ...item } }));
    const result = await client.callTool({ name: tool, arguments: input });
    console.log(JSON.stringify({ ...completed, item: { ...completed.item, ...item, result: { content: result.content, structured_content: null }, status: result.isError ? "failed" : "completed" } }));
    return JSON.parse(result.content[0].text);
  };
  const { threads } = await call("threads", { composition: step.comments });
  for (const { id } of threads) await call("answer_comment", { name: step.comments, id, words: `Done: ${id}.` });
  await client.close();
}
const last = JSON.parse(lines.at(-2));
last.item.text = typeof step.say === "string" ? step.say : JSON.stringify(step.say);
for (const line of [...lines.slice(0, -2), JSON.stringify(last), lines.at(-1)]) console.log(line);
