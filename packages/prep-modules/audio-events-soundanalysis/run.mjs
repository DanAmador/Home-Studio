// The module's command: finds the analyzer the setup built in request.cache and hands it the request, which it reads
// from stdin itself and answers on stdout in the contract's JSON lines.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const raw = Buffer.concat(chunks);
const request = JSON.parse(raw.toString("utf8"));
const binary = path.join(request.cache, "audio-events");
if (!existsSync(binary)) {
  console.log(JSON.stringify({ failed: { message: `The analyzer isn't built in ${request.cache}: the module's setup (build.sh) has not run.` } }));
  process.exit(1);
}
const child = spawn(binary, [], { stdio: ["pipe", "inherit", "inherit"] });
child.stdin.on("error", () => undefined);
child.stdin.end(raw);
child.on("exit", (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
