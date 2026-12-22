#!/usr/bin/env node
// A stand-in for the Codex CLI, so no test calls Codex. It prints the lines of codex-stream.jsonl (a real `codex exec --json`
// turn's, with the paths replaced), its last words the ones a test planned.
//
// FAKE_CODEX_PLAN: a JSON file, a list of { when, say }: the first whose `when` is in the prompt answers with `say`.
//   { when, fail } ends the turn as a spent account's does.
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
const last = JSON.parse(lines.at(-2));
last.item.text = typeof step.say === "string" ? step.say : JSON.stringify(step.say);
for (const line of [...lines.slice(0, -2), JSON.stringify(last), lines.at(-1)]) console.log(line);
