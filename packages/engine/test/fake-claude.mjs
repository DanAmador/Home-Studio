#!/usr/bin/env node
// A stand-in for the Claude Code CLI, so no test calls Claude. It prints the stream-json lines of
// agent-stream.jsonl under the session id it was given, with the structured output a test planned.
//
// FAKE_CLAUDE_PLAN: a JSON file, an array with one step per invocation (the last repeats):
//   { output }  answer with this structured output
//   { error }   end with an error result, as an expired login does
//   { hang }    print the init line and wait to be killed
//   { hold }    wait until this file exists, then answer
//   { exit }    end without a result line, with this exit code
//   { call }    use one of HomeStudio's tools for real, `{ tool, args }`, over the MCP server it was given, then say what came of it
// FAKE_CLAUDE_LOG: each invocation's args, stdin prompt, cwd and CLAUDE_CONFIG_DIR are appended to it as a JSON line,
// a SIGTERM it receives to `<log>.signals`, and its first process id is written to `<log>.pid`.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";

// The prompt arrives on standard input, as the real CLI reads it.
let prompt = "";
for await (const chunk of process.stdin) prompt += chunk;

const args = process.argv.slice(2);
const log = process.env.FAKE_CLAUDE_LOG;
const plan = JSON.parse(readFileSync(process.env.FAKE_CLAUDE_PLAN, "utf8"));
const turn = existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean).length : 0;
// Before the call is logged, so a test that waits for the log line finds SIGTERM handled.
process.on("SIGTERM", () => {
  appendFileSync(`${log}.signals`, `SIGTERM ${turn}\n`);
  process.exit(143);
});
if (turn === 0) writeFileSync(`${log}.pid`, String(process.pid));
appendFileSync(log, `${JSON.stringify({ args, prompt, cwd: process.cwd(), configDir: process.env.CLAUDE_CONFIG_DIR ?? null })}\n`);
const step = plan[Math.min(turn, plan.length - 1)];

const flag = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const session = flag("--session-id") ?? flag("--resume");
const [init, ...rest] = readFileSync(new URL("./agent-stream.jsonl", import.meta.url), "utf8")
  .split("\n")
  .filter(Boolean)
  .map((line) => JSON.parse(line));
const result = rest.pop();
const print = (event) => process.stdout.write(`${JSON.stringify({ ...event, session_id: session })}\n`);

print(init);
if (step.hang) {
  setInterval(() => undefined, 1000);
} else {
  if (step.hold) while (!existsSync(step.hold)) await new Promise((r) => setTimeout(r, 10));
  if (step.exit !== undefined) {
    process.stderr.write("fake-claude: gave up\n");
    process.exitCode = step.exit;
  } else if (step.call) {
    const { tool, args: input } = step.call;
    const [{ Client }, { StreamableHTTPClientTransport }] = await Promise.all([import("@modelcontextprotocol/sdk/client/index.js"), import("@modelcontextprotocol/sdk/client/streamableHttp.js")]);
    const client = new Client({ name: "fake-claude", version: "0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(JSON.parse(flag("--mcp-config")).mcpServers.homestudio.url)));
    const say = (type, content) => print({ type, message: { role: type, model: "claude-sonnet-4-6", content } });
    say("assistant", [{ type: "tool_use", id: `toolu_${turn}`, name: `mcp__homestudio__${tool}`, input }]);
    const answer = await client.callTool({ name: tool, arguments: input });
    await client.close();
    say("user", [{ type: "tool_result", tool_use_id: `toolu_${turn}`, content: answer.content, is_error: answer.isError === true }]);
    say("assistant", [{ type: "text", text: answer.isError ? "That didn't work." : "Done." }]);
    print(result);
  } else {
    for (const event of rest) print(event);
    print(step.error ? { ...result, is_error: true, result: step.error, structured_output: undefined } : { ...result, structured_output: step.output });
  }
}
