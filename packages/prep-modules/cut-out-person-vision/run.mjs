// The cut-out.person-vision module's command (ticket 805):
// - In PrepRunner mode (no CLI file args): reads a PrepRequest JSON on stdin, finds or builds the Swift binary
//   in request.cache, and hands it the request; stdout streams the contract's JSON lines.
// - In standalone CLI mode (`node run.mjs <input> [output] [--from N] [--to N] [--quality accurate|balanced|fast] [--crf N]`):
//   builds a PrepRequest and runs the same native Apple Vision person-segmentation pipeline.
import { execFileSync, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const BINARY_NAME = "cut-out-person-vision";

function fail(message) {
  console.log(JSON.stringify({ failed: { message } }));
  process.exit(1);
}

function parseCliRequest(argv) {
  let input = null;
  let output = null;
  const params = { from: 0, quality: "accurate", crf: 28 };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--from" && i + 1 < argv.length) params.from = Number(argv[++i]);
    else if (arg === "--to" && i + 1 < argv.length) params.to = Number(argv[++i]);
    else if (arg === "--quality" && i + 1 < argv.length) params.quality = argv[++i];
    else if (arg === "--crf" && i + 1 < argv.length) params.crf = Number(argv[++i]);
    else if (!arg.startsWith("-")) {
      if (!input) input = arg;
      else if (!output) output = arg;
    }
  }
  if (!input) return null;
  const resolvedIn = path.resolve(input);
  const resolvedOut = output
    ? path.resolve(output)
    : path.join(path.dirname(resolvedIn), `${path.basename(resolvedIn, path.extname(resolvedIn))}.cut-out.webm`);
  return {
    recording: { real: resolvedIn },
    inputs: { recording: { file: resolvedIn } },
    params,
    outputs: { "cut-out": resolvedOut },
    tools: { ffmpeg: process.env.FFMPEG || "ffmpeg", ffprobe: process.env.FFPROBE || "ffprobe" },
    cache: process.env.PREP_CACHE || path.join(here, ".build"),
  };
}

function ensureBinary(cacheDir) {
  const binary = path.join(cacheDir, BINARY_NAME);
  if (existsSync(binary)) return binary;
  if (process.platform !== "darwin") {
    fail(`Apple Vision person segmentation only runs on macOS (this is ${process.platform}).`);
  }
  try {
    execFileSync("sh", [path.join(here, "build.sh")], {
      env: { ...process.env, PREP_CACHE: cacheDir },
      stdio: ["ignore", "ignore", "pipe"],
    });
  } catch (error) {
    const stderr = error?.stderr ? String(error.stderr).trim() : String(error);
    fail(`Could not build ${BINARY_NAME} in ${cacheDir}: ${stderr}`);
  }
  if (!existsSync(binary)) {
    fail(`The tool wasn't built in ${cacheDir}: build.sh exited without creating ${BINARY_NAME}.`);
  }
  return binary;
}

async function main() {
  const cliArgs = process.argv.slice(2);
  let raw;
  let request;

  if (cliArgs.length > 0) {
    request = parseCliRequest(cliArgs);
    if (!request) fail("Usage: node run.mjs <input-video> [output.webm] [--from N] [--to N] [--quality accurate|balanced|fast] [--crf N]");
    raw = Buffer.from(JSON.stringify(request), "utf8");
  } else {
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    raw = Buffer.concat(chunks);
    try {
      request = JSON.parse(raw.toString("utf8"));
    } catch (error) {
      fail(`Invalid PrepRequest JSON on stdin: ${error?.message ?? error}`);
    }
  }

  const cacheDir = request.cache || process.env.PREP_CACHE || path.join(here, ".build");
  const binary = ensureBinary(cacheDir);

  const child = spawn(binary, [], { stdio: ["pipe", "inherit", "inherit"] });
  child.stdin.on("error", () => undefined);
  child.stdin.end(raw);
  child.on("exit", (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
}

main().catch((error) => {
  fail(`cut-out.person-vision: ${error?.stack ?? error}`);
});
