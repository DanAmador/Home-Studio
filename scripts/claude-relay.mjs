#!/usr/bin/env node
// A stand-in for the Claude CLI as the engine's `agent.command` (homestudio.config.json): each turn the engine
// would send to `claude -p` is written to a queue folder as `<id>.ask.json`, and this waits for whoever answers
// (a Claude Code session watching the folder) to write `<id>.answer.json`, then answers the engine as the CLI's
// stream-json would. For when the agent's own account can't run (2026-11-08: its weekly limit).
//
// Queue: $CLAUDE_RELAY_DIR, else ~/HomeStudio-sets/relay. An answer file is `{ "output": <the JSON the schema asks for> }`
// or `{ "error": "why" }`. The ask holds the prompt, the schema, the turn's folder (`cwd`, where files it names are),
// the tools the turn was allowed and the model asked for.
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
// `-p` with no prompt after it (the next word a flag, or none): the prompt comes on stdin, as the prep modules send a long one.
const given = opt("-p");
const fromStdin = args.includes("-p") && (given === undefined || given.startsWith("--"));
const readStdin = () => {
  try {
    return readFileSync(0, "utf8");
  } catch {
    return "";
  }
};
// `--output-format json`: one JSON object, the result alone, as the CLI prints it; else stream-json lines.
const single = opt("--output-format") === "json";
const dir = process.env.CLAUDE_RELAY_DIR ?? path.join(homedir(), "HomeStudio-sets", "relay");
mkdirSync(dir, { recursive: true });

const id = `${new Date().toISOString().replace(/[:.]/g, "-")}-${randomUUID().slice(0, 8)}`;
const schema = opt("--json-schema");
const ask = {
  id,
  prompt: fromStdin ? readStdin() : (given ?? ""),
  schema: schema ? JSON.parse(schema) : null,
  cwd: process.cwd(),
  model: opt("--model") ?? null,
  allowedTools: opt("--allowedTools")?.split(",") ?? [],
  session: opt("--session-id") ?? opt("--resume") ?? null,
  askedAt: new Date().toISOString(),
};
const askFile = path.join(dir, `${id}.ask.json`);
const answerFile = path.join(dir, `${id}.answer.json`);
writeFileSync(`${askFile}.tmp`, JSON.stringify(ask, null, 2));
renameSync(`${askFile}.tmp`, askFile);

const say = (event) => process.stdout.write(`${JSON.stringify(event)}\n`);
if (!single) say({ type: "system", subtype: "init", session_id: ask.session ?? id, model: "relay" });

// Exit once the event is written: stdout to a pipe is written asynchronously, and an answer over the pipe's 64 KiB was cut off at exit (comedy-pass 531).
const done = (event, code) => {
  process.stdout.write(`${JSON.stringify(event)}\n`, () => process.exit(code));
};
const stop = () => {
  // The engine stopped the turn (a timeout, a cancelled run): the ask is taken back.
  try {
    renameSync(askFile, path.join(dir, `${id}.cancelled.json`));
  } catch {}
  process.exit(143);
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);

const timer = setInterval(() => {
  if (!existsSync(answerFile)) return;
  let answer;
  try {
    answer = JSON.parse(readFileSync(answerFile, "utf8"));
  } catch {
    return; // being written
  }
  clearInterval(timer);
  try {
    renameSync(askFile, path.join(dir, `${id}.done.json`));
  } catch {}
  if (answer.error) done({ type: "result", subtype: "error_during_execution", is_error: true, result: String(answer.error), session_id: ask.session ?? id }, 1);
  done({ type: "result", subtype: "success", is_error: false, result: typeof answer.output === "string" ? answer.output : JSON.stringify(answer.output), ...(typeof answer.output === "string" ? {} : { structured_output: answer.output }), session_id: ask.session ?? id }, 0);
}, 500);
// Never left waiting on a removed ask.
setInterval(() => {
  if (!existsSync(askFile) && !existsSync(answerFile)) {
    rmSync(answerFile, { force: true });
    done({ type: "result", subtype: "error_during_execution", is_error: true, result: "The relay's ask was removed unanswered." }, 1);
  }
}, 5000);
