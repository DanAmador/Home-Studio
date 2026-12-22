// The command of the speaking.light-asd prep module: reads a PrepRequest on stdin, has the face reader the setup built find each
// person's face in the top of their people-track box, has Light-ASD (asd.py, in the Python of params.modelDir) score each face a
// frame against the recording's own sound, and writes the speaking segments to outputs.speaking, answering in the prep
// contract's JSON lines.
import { spawn } from "node:child_process";
import { closeSync, existsSync, openSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { samplesOf, segmentsOf } from "./speaking.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const say = (line) => console.log(JSON.stringify(line));

/** Runs `command`, its stdin `input`, its stdout to `out` (a file) and its progress lines (JSON on stderr) passed on. */
function run(command, args, input, out) {
  return new Promise((resolve, reject) => {
    const fd = out ? openSync(out, "w") : "ignore";
    const child = spawn(command, args, { stdio: ["pipe", fd, "pipe"] });
    if (out) closeSync(fd);
    let tail = "";
    child.stderr.on("data", (chunk) => {
      for (const line of String(chunk).split("\n")) {
        if (line.startsWith('{"progress"')) console.log(line);
        else if (line.trim()) tail = `${tail}\n${line}`.slice(-2000);
      }
    });
    child.stdin.on("error", () => undefined);
    child.stdin.end(input ?? "");
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`${path.basename(command)} stopped (${code}):${tail}`))));
  });
}

async function main() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const request = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  const { inputs, params, outputs, recording } = request;
  const out = outputs?.speaking;
  if (!out || !inputs?.regions || !inputs?.audio) throw new Error("The request has no regions and audio inputs and speaking output.");
  const faces = path.join(request.cache, "faces");
  if (!existsSync(faces)) throw new Error(`The face reader isn't built in ${request.cache}: the module's setup (build.sh) has not run.`);
  const models = params.modelDir || path.join(request.models, "light-asd");
  const python = path.join(models, "venv", "bin", "python");
  const weights = path.join(models, "repo", "weight", params.weights);
  for (const need of [python, weights]) if (!existsSync(need)) throw new Error(`${need} is missing: modelDir needs Light-ASD's checkout (repo/) and a Python with torch (venv/).`);

  const film = JSON.parse(await readFile(inputs.regions.file, "utf8"));
  const length = recording.seconds ?? (film.parameters?.frames ?? 0) / (film.fps || 30);
  const from = Math.min(params.start, length);
  const to = params.seconds > 0 ? Math.min(length, from + params.seconds) : length;
  if (!(to > from)) throw new Error(`Nothing to look at: the recording is ${length} s long and the module was asked for ${from}–${to} s.`);
  const samples = samplesOf(film, from, to, params.sampleFps);
  if (!samples.some((s) => Object.keys(s.people).length)) {
    await writeFile(out, "[]\n");
    say({ done: { labels: { speaking: [] }, notes: ["Nobody on stage there."] } });
    return;
  }
  const samplesFile = path.join(request.scratch, "samples.json");
  const facesFile = path.join(request.scratch, "faces.jsonl");
  const scoresFile = path.join(request.scratch, "scores.json");
  const ask = JSON.stringify({ video: recording.real, samples });
  await writeFile(samplesFile, ask);
  say({ progress: { phase: "faces", detail: `${samples.length} samples` } });
  await run(faces, [], ask, facesFile);
  const asd = path.join(request.scratch, "asd.json");
  await writeFile(
    asd,
    JSON.stringify({
      repo: path.join(models, "repo"),
      weights,
      video: recording.real,
      start: from,
      seconds: to - from,
      wav: inputs.audio.file,
      offset: 0,
      faces: facesFile,
      samples: samplesFile,
      out: scoresFile,
      grow: params.grow,
      level: params.level,
      threads: params.threads,
      ffmpeg: request.tools.ffmpeg,
      ffprobe: request.tools.ffprobe,
    }),
  );
  say({ progress: { phase: "scoring" } });
  await run(python, ["-I", path.join(here, "asd.py"), asd]);
  const scored = JSON.parse(await readFile(scoresFile, "utf8"));
  const segments = segmentsOf(scored, { threshold: params.threshold, margin: params.margin, smooth: params.smooth, minSeconds: params.minSeconds });
  await writeFile(out, `${JSON.stringify(segments, null, 1)}\n`);
  const people = [...new Set(segments.map((s) => s.label))].sort();
  const talked = (p) => Math.round(segments.filter((s) => s.label === p).reduce((n, s) => n + s.end - s.start, 0));
  say({ done: { labels: { speaking: people }, notes: [`Speaking over ${Math.round(to - from)} s from ${Math.round(from)} s: ${people.map((p) => `${p} ${talked(p)} s`).join(", ") || "nobody"}.`] } });
}

main().catch((error) => {
  say({ failed: { message: error instanceof Error ? error.message : String(error) } });
  process.exitCode = 1;
});
