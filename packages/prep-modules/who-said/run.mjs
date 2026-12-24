// The who-said step's command (two-new-shows 443): reads a request on stdin, scores each face of the picture against the
// voice's own sound (Light-ASD, the speaking.light-asd module's face reader and asd.py), embeds the voice's word groups (the
// speakers.sherpa module's TitaNet small), votes each word's person (who-said.mjs), asks the agent about the stretches the
// vote is unsure of, and writes { segments, words, notes } to `out`. Progress and the result as the prep contract's JSON lines.
//
// The request: { picture: { video, regions, speaking?, from, to }  (the picture's file, its people track body, its speaking
//                                                         track body (speaking.light-asd), seconds of it)
//                voice: { audio, words, speakers }      (the voice's file, all its words [{ id, text, start, end }] and its
//                                                         diarization segments, both files, seconds of the voice)
//                offset                                 (a second of the picture is the voice's second plus this)
//                params, out, cache, models, scratch, tools: { ffmpeg, ffprobe, agent },
//                only }                                 ("study": the sound, faces and scores of that stretch, kept in the
//                                                         cache in fixed pieces of the recording (pieces.mjs), and no answer)
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, existsSync, openSync, readSync, statSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { askAgent, jsonOf } from "../sections-claude/sections.mjs";
import { wavFormat } from "../wav.mjs";
import { speakerModels } from "../speakers-sherpa/models.mjs";
import { sherpaPackage } from "../speakers-sherpa/speakers.mjs";
import { samplesOf, segmentsOf as speakingSegments } from "../speaking-light-asd/speaking.mjs";
import { FACE_PIECE, piecesIn, runsOf, SCORE_PIECE, scoreSpan, stitch } from "./pieces.mjs";
import { applyAnswer, DEFAULTS, faceOf, OFF, groupsOf, labelAt, linesOf, nearestVoice, promptFor, r3, segmentsOf, stretchesOf, sureStretches, voicesOf, vote } from "./who-said.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const asdDir = path.join(here, "..", "speaking-light-asd");
const say = (line) => console.log(JSON.stringify(line));
const hash = (...parts) => createHash("sha256").update(parts.map((p) => (typeof p === "string" ? p : JSON.stringify(p))).join("\n")).digest("hex").slice(0, 20);
const RATE = 16000;

/** Runs `command`, its stdin `input`, its stdout to `out` (a file); its progress lines (JSON on stderr) passed on. */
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

/** The program the runner named in the request; none is a fault (the runner finds ffmpeg once, from the config), never a name looked up on the PATH. */
function need(tools, name) {
  if (!tools?.[name]) throw new Error(`The request names no ${name} (tools.${name}); the prep runner gives it.`);
  return tools[name];
}

/** Writes a file whole or not at all; a part file a process, so two at once don't write into each other. */
async function keep(file, text) {
  const part = `${file}.${process.pid}.part`;
  await writeFile(part, text);
  await rename(part, file);
}

/** How long a film is, in seconds; NaN where ffprobe can't say. */
async function secondsOf(tools, video, scratch) {
  const out = path.join(scratch, "seconds.txt");
  await run(need(tools, "ffprobe"), ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", video], "", out).catch(() => undefined);
  return Number.parseFloat(await readFile(out, "utf8").catch(() => ""));
}

/**
 * The study of `from`..`to` of the picture: the faces in it and Light-ASD's scores of them against the voice's sound, each piece
 * of the recording's own time it touches read from the cache, or made and kept there. A piece's file is written in the scratch
 * folder and moved in whole, so a study stopped half way keeps the pieces it finished. Answers the people track's body, the
 * face reader's lines and the scores over that stretch.
 */
async function study({ picture, voice, offset, params, cache, scratch, tools, storeModels, wav, audioSeen }) {
  const models = params.modelDir || path.join(storeModels, "light-asd");
  const python = path.join(models, "venv", "bin", "python");
  const weights = path.join(models, "repo", "weight", params.weights || "pretrain_AVA_CVPR.model");
  for (const file of [python, weights]) if (!existsSync(file)) throw new Error(`${file} is missing: modelDir needs Light-ASD's checkout (repo/) and a Python with torch (venv/).`);
  const reader = path.join(cache, "faces");
  if (!existsSync(reader)) {
    say({ progress: { phase: "building the face reader" } });
    const built = path.join(scratch, "faces");
    await run("swiftc", ["-O", "-o", built, path.join(asdDir, "faces.swift")]);
    await rename(built, reader);
  }
  const film = JSON.parse(await readFile(picture.regions, "utf8"));
  const sampleFps = params.sampleFps ?? 10;
  const seen = statSync(picture.video);
  const { from, to } = picture;

  // The faces: a piece is keyed by the film and its own samples, so a people track mended elsewhere leaves it standing.
  const faces = new Map();
  const faceOfPiece = (n) => {
    if (!faces.has(n)) {
      const samples = samplesOf(film, n * FACE_PIECE, (n + 1) * FACE_PIECE, sampleFps);
      const key = hash("face-piece", picture.video, seen.size, seen.mtimeMs, samples);
      faces.set(n, { n, samples, key, file: path.join(cache, `face-piece-${key}.jsonl`) });
    }
    return faces.get(n);
  };
  let end = null;
  const seconds = async () => (end ??= await secondsOf(tools, picture.video, scratch));
  const readFaces = async (ns) => {
    const missing = ns.map(faceOfPiece).filter((p) => !existsSync(p.file));
    if (!missing.length) return;
    // Past the film's end there is nothing to read, and the reader refuses to try.
    const last = (await seconds()) - 0.05;
    const looked = new Map(missing.map((p) => [p.n, p.samples.filter((s) => !(s.t > last))]));
    const peopled = missing.filter((p) => looked.get(p.n).some((s) => Object.keys(s.people).length));
    for (const p of missing) if (!peopled.includes(p)) await keep(p.file, looked.get(p.n).map((s) => `${JSON.stringify({ t: s.t, faces: {} })}\n`).join(""));
    for (const ns of runsOf(peopled.map((p) => p.n), SCORE_PIECE / FACE_PIECE)) {
      const samples = ns.flatMap((n) => looked.get(n));
      say({ progress: { phase: "faces", detail: `${samples.length} samples` } });
      const found = path.join(scratch, "faces.jsonl");
      await run(reader, [], JSON.stringify({ video: picture.video, samples }), found);
      const lines = linesIn(await readFile(found, "utf8"));
      for (const n of ns) await keep(faceOfPiece(n).file, lines.filter((l) => piecesIn(l.t, l.t + 0.001, FACE_PIECE)[0] === n).map((l) => `${JSON.stringify(l)}\n`).join(""));
    }
  };
  const linesOfPieces = async (ns) => (await Promise.all(ns.map((n) => readFile(faceOfPiece(n).file, "utf8")))).flatMap(linesIn);

  const grow = params.grow ?? 1.4;
  const level = params.level ?? true;
  const pieces = [];
  for (const n of piecesIn(from, to, SCORE_PIECE)) {
    const whole = scoreSpan(n);
    const under = piecesIn(whole.from, whole.to, FACE_PIECE);
    const file = path.join(cache, `asd-piece-${hash("asd-piece", n, whole, under.map((k) => faceOfPiece(k).key), voice.audio, audioSeen.size, audioSeen.mtimeMs, offset, grow, level, weights)}.json`);
    // A voice that goes on past the end of the film: nobody to see there.
    if (!existsSync(file) && (await seconds()) <= n * SCORE_PIECE) await keep(file, JSON.stringify({ fps: 25, start: n * SCORE_PIECE, frames: 0, people: {} }));
    if (!existsSync(file)) {
      await readFaces(under);
      const span = scoreSpan(n, await seconds());
      const [q, samplesFile, facesFile, scored] = ["asd.json", "samples.json", "asd-faces.jsonl", "scores.json"].map((f) => path.join(scratch, f));
      await writeFile(samplesFile, JSON.stringify({ video: picture.video, samples: under.flatMap((k) => faceOfPiece(k).samples) }));
      await writeFile(facesFile, (await linesOfPieces(under)).map((l) => `${JSON.stringify(l)}\n`).join(""));
      await writeFile(
        q,
        JSON.stringify({
          repo: path.join(models, "repo"),
          weights,
          video: picture.video,
          start: span.from,
          // Half a frame over, so a length that is whole frames isn't cut one short.
          seconds: span.to - span.from + 0.02,
          // Read in one go: a second read inside the piece would put an edge of every window there.
          chunk: SCORE_PIECE * 2,
          wav,
          // The wav's second the picture's second 0 is.
          offset: -offset,
          faces: facesFile,
          samples: samplesFile,
          out: scored,
          grow,
          level,
          threads: params.threads ?? 4,
          ffmpeg: need(tools, "ffmpeg"),
          ffprobe: need(tools, "ffprobe"),
        }),
      );
      say({ progress: { phase: "scoring faces against the voice" } });
      await run(python, ["-I", path.join(asdDir, "asd.py"), q]);
      await rename(scored, file);
    }
    pieces.push({ n, file });
  }
  // The faces of the stretch itself: there already where its scores were made now, and mended where only the scores were left.
  const own = piecesIn(from, to, FACE_PIECE);
  await readFaces(own);
  const lines = (await linesOfPieces(own)).filter((l) => l.t >= from - 1e-6 && l.t < to - 1e-6);
  const scored = stitch(await Promise.all(pieces.map(async ({ n, file }) => ({ n, scored: JSON.parse(await readFile(file, "utf8")) }))), from, to);
  return { film, lines, scored };
}

/** The voice's whole sound, 16 kHz mono, once per file. ponytail: about 2 MB a minute in the cache, kept. */
async function soundOf(voice, cache, scratch, tools) {
  const audioSeen = statSync(voice.audio);
  const wav = path.join(cache, `voice-${hash(voice.audio, audioSeen.size, audioSeen.mtimeMs)}.wav`);
  if (!existsSync(wav)) {
    say({ progress: { phase: "sound" } });
    await run(need(tools, "ffmpeg"), ["-nostdin", "-v", "error", "-y", "-i", voice.audio, "-ac", "1", "-ar", String(RATE), "-c:a", "pcm_s16le", "-f", "wav", path.join(scratch, "voice.wav")]);
    await rename(path.join(scratch, "voice.wav"), wav);
  }
  return { wav, audioSeen };
}

/** The speaker-embedding model, loaded. */
async function voiceModel(params, storeModels) {
  const model = params.embeddingModel || (await speakerModels(storeModels, ["embedding"])).embedding;
  if (!existsSync(model)) throw new Error(`The speaker-embedding model ${model} is missing.`);
  const pkg = sherpaPackage(params.sherpaDir || "");
  const sherpa = createRequire(path.join(pkg, "package.json"))(pkg);
  return new sherpa.SpeakerEmbeddingExtractor({ model, numThreads: params.threads ?? 4, debug: 0 });
}

/** The face reader's lines, parsed. */
const linesIn = (text) => text.split("\n").filter((l) => l.startsWith("{")).map((l) => JSON.parse(l));

/** Where a WAV's samples begin: past its data chunk's header. */
function dataAt(fd) {
  const head = Buffer.alloc(65536);
  const read = readSync(fd, head, 0, head.length, 0);
  const format = wavFormat(head.subarray(0, read));
  if (!format) throw new Error("The voice's sound has no data chunk.");
  return format.data;
}

/** The samples of a 16 kHz mono 16-bit WAV over `a`..`b` seconds, read from the file, its samples from byte `data`. */
function samplesFrom(fd, data, a, b, size) {
  const first = Math.max(0, Math.round(a * RATE));
  const count = Math.max(0, Math.min(Math.round(b * RATE), Math.floor((size - data) / 2)) - first);
  const buf = Buffer.alloc(count * 2);
  readSync(fd, buf, 0, count * 2, data + first * 2);
  const out = new Float32Array(count);
  for (let i = 0; i < count; i++) out[i] = buf.readInt16LE(i * 2) / 32768;
  return out;
}

async function main() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const request = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  const { picture, voice, params = {}, out, cache, models: storeModels, scratch, tools = {} } = request;
  // To the millisecond, so the same sync worked out through two scenes finds the same pieces.
  const offset = r3(request.offset);
  const o = { ...DEFAULTS, ...Object.fromEntries(Object.entries(params).filter(([k]) => k in DEFAULTS)) };
  await mkdir(cache, { recursive: true });
  await mkdir(scratch, { recursive: true });
  const notes = [];
  if (request.only === "study") {
    const { wav, audioSeen } = await soundOf(voice, cache, scratch, tools);
    await study({ picture, voice, offset, params, cache, scratch, tools, storeModels, wav, audioSeen });
    say({ done: { notes } });
    return;
  }
  // All the voice's words (the voices are learned over the whole of it); the step labels those in the picture's stretch.
  const allWords = JSON.parse(await readFile(voice.words, "utf8"))
    .filter((w) => Number.isFinite(w.start) && Number.isFinite(w.end) && w.end > w.start - 1e-9)
    .sort((a, b) => a.start - b.start);
  const words = allWords.filter((w) => w.end > picture.from - offset && w.start < picture.to - offset);
  const diar = JSON.parse(await readFile(voice.speakers, "utf8")).filter((s) => s.label && s.label !== "room");
  if (!words.length) {
    await keep(out, JSON.stringify({ segments: [], words: [], notes: ["No words there."] }));
    say({ done: { notes: ["No words there."] } });
    return;
  }

  const { wav, audioSeen } = await soundOf(voice, cache, scratch, tools);

  // Faces, then Light-ASD against the voice's sound, from the pieces of the recording kept in the cache.
  const { film, lines: faceLines, scored } = await study({ picture, voice, offset, params, cache, scratch, tools, storeModels, wav, audioSeen });
  // The faces found, for the step to keep as the picture's faces track (446): framing a person from their face.
  if (request.facesOut) await writeFile(request.facesOut, faceLines.map((l) => `${JSON.stringify(l)}\n`).join(""));

  // Voice prints: a group of words, and a single word, of `voiceLeast` seconds or more.
  const labels = words.map((w) => labelAt(diar, w.start, w.end));
  const groups = groupsOf(words, labels, o);
  // The voices, learned over the whole recording: every stretch the face model is sure of (the picture's speaking track, and
  // in this stretch the scores against the voice's own sound), outside `holdOut`, embedded and clustered. A voice is a person
  // wherever they stand; each is lined up with the boxes its stretches were seen in.
  const holdOut = Array.isArray(params.holdOut) && params.holdOut.length === 2 ? params.holdOut : null;
  const span = [picture.from, picture.to];
  const speaking = picture.speaking ? JSON.parse(await readFile(picture.speaking, "utf8")).filter((s) => s.end <= span[0] || s.start >= span[1]) : [];
  const own = speakingSegments(scored, { threshold: 0, margin: 0.3, smooth: 0.3, minSeconds: 0.3 });
  const stretches = sureStretches([...speaking, ...own], allWords, offset, { sureLead: o.sureLead, holdOut });
  const fd = openSync(wav, "r");
  const size = statSync(wav).size;
  const data = dataAt(fd);
  // The voice model is loaded only where something is long enough to be heard by it.
  const heard = stretches.length > 0 || groups.some((g) => g.end - g.start >= o.voiceLeast);
  const extractor = heard ? await voiceModel(params, storeModels) : null;
  const embed = (a, b) => {
    const stream = extractor.createStream();
    stream.acceptWaveform({ sampleRate: RATE, samples: samplesFrom(fd, data, a, b, size) });
    stream.inputFinished();
    const e = Array.from(extractor.compute(stream));
    const n = Math.hypot(...e);
    return n > 0 ? e.map((x) => x / n) : null;
  };
  say({ progress: { phase: "voice prints", detail: `${groups.length} groups` } });
  const embeddings = new Array(words.length).fill(null);
  for (const g of groups) {
    const whole = g.end - g.start >= o.voiceLeast ? embed(g.start, g.end) : null;
    for (let i = g.from; i < g.to; i++) embeddings[i] = g.to - g.from > 1 && words[i].end - words[i].start >= o.voiceLeast ? embed(words[i].start, words[i].end) : whole;
  }

  say({ progress: { phase: "learning the voices", detail: `${stretches.length} sure stretches` } });
  const items = stretches.flatMap((x) => {
    const value = embed(x.start, x.end);
    return value ? [{ ...x, value, seconds: x.end - x.start }] : [];
  });
  closeSync(fd);
  const learned = voicesOf(items, { join: params.join ?? 0.5, least: params.voiceSeconds ?? 20 });
  const lined = items.map((x, i) => ({ t: (x.start + x.end) / 2, who: x.box, voice: learned.assign[i], seconds: x.seconds }));
  // Each voice with the minutes of the voice it was learned in, so a person can name it.
  const voices = learned.voices.map(({ centroid, ...v }) => ({ ...v, minutes: [...new Set(items.filter((_, i) => learned.assign[i] === v.id).map((x) => Math.floor(x.start / 60)))].sort((a, b) => a - b) }));
  notes.push(`Voices from ${Math.round(items.reduce((n, x) => n + x.seconds, 0))} s of sure speech: ${voices.map((v) => `${v.id} ${Math.round(v.seconds)} s (${Object.entries(v.boxes).sort((a, b) => b[1] - a[1]).map(([p, n]) => `${p} ${Math.round(n)} s`).join(", ")}; within ${v.within}, against ${v.against})`).join("; ")}.`);

  // The vote.
  const faceScores = words.map((w) => faceOf(scored, offset, w.start, w.end));
  // Who is on stage around each word: whoever the people track has within `onStage` seconds either way, their face found or not
  // (446). The tracker loses a person who steps in front of another for a while; they are still there to have said it.
  const fps = film.fps || 30;
  const reach = params.onStage ?? 10;
  const rows = (film.rows ?? []).map((r) => ({ t: r.frame / fps, who: Object.keys(r.regions ?? {}).filter((p) => r.regions[p]) })).filter((r) => r.t >= picture.from - reach && r.t <= picture.to + reach);
  const present = words.map((w) => {
    const t = (w.start + w.end) / 2 + offset;
    return [...new Set(rows.filter((r) => Math.abs(r.t - t) <= reach).flatMap((r) => r.who))].sort();
  });
  const decided = vote(words, { labels, faces: faceScores, embeddings, voices: learned.voices, lined, present }, o);
  const people = [...new Set([...faceScores.flatMap((f) => Object.keys(f)), ...present.flat()])].sort();

  // The conversation: each unsure stretch to the agent, its answer cached by the prompt.
  const agent = Array.isArray(tools.agent) && tools.agent.length ? tools.agent : null;
  const lines = linesOf(words, decided, o);
  const asking = stretchesOf(lines, params.context ?? 8);
  let asked = 0;
  let changed = 0;
  if (asking.length && !agent) notes.push(`${lines.filter((l) => l.unsure).length} unsure lines left to the vote: no agent is configured.`);
  // Where each person stands, left to right, for the agent.
  const xs = {};
  for (const row of film.rows ?? []) {
    const t = row.frame / (film.fps || 30);
    if (t < picture.from || t > picture.to) continue;
    for (const [p, b] of Object.entries(row.regions ?? {})) if (b) (xs[p] ??= []).push(b[0] + b[2] / 2);
  }
  const mid = Object.fromEntries(Object.entries(xs).map(([p, v]) => [p, v.sort((a, b) => a - b)[Math.floor(v.length / 2)]]));
  const order = people.filter((p) => mid[p] !== undefined).sort((a, b) => mid[a] - mid[b]);
  const where = Object.fromEntries(order.map((p, n) => [p, order.length < 2 ? "" : n === 0 ? "stands left" : n === order.length - 1 ? "stands right" : "stands in the middle"]));
  await mkdir(path.join(cache, "answers"), { recursive: true });
  for (const [n, [a, b]] of agent ? asking.entries() : []) {
    const part = lines.slice(a, b);
    const here = [...new Set(part.flatMap((l) => [...decided.slice(l.from, l.to).flatMap((d) => Object.keys(d.detail?.face ?? {})), ...present.slice(l.from, l.to).flat()]))].sort();
    if (!here.length) continue;
    here.push(OFF);
    const prompt = promptFor(part, decided, { people: here, where, language: params.language ?? "" });
    const file = path.join(cache, "answers", `${hash(prompt, params.model ?? "")}.json`);
    say({ progress: { phase: "asking", detail: `${n + 1} of ${asking.length}` } });
    let answer;
    if (existsSync(file)) answer = JSON.parse(await readFile(file, "utf8"));
    else {
      try {
        answer = jsonOf(await askAgent(agent, prompt, { model: params.model || undefined, signal: AbortSignal.timeout((params.agentSeconds ?? 300) * 1000) }));
        await keep(file, JSON.stringify(answer));
      } catch (error) {
        notes.push(`Stretch ${n + 1} left to the vote: ${error instanceof Error ? error.message : error}`);
        continue;
      }
    }
    asked++;
    const applied = applyAnswer(answer, part, decided, { people: here });
    changed += applied.changed.length;
    notes.push(...applied.notes);
  }

  const segments = segmentsOf(words, decided);
  const perWord = words.map((w, i) => ({ id: w.id, start: w.start, end: w.end, text: w.text, label: labels[i], ...decided[i], faceScore: faceScores[i], heard: embeddings[i] ? nearestVoice(embeddings[i], learned.voices) : null }));
  await keep(out, JSON.stringify({ segments, words: perWord, voices, between: learned.between, stretches: stretches.length, notes }));
  const talk = Object.fromEntries([...people, OFF].map((p) => [p, segments.filter((s) => s.label === p).length]));
  say({
    done: {
      notes: [
        `${segments.length} words: ${Object.entries(talk).map(([p, n]) => `${p} ${n}`).join(", ")}; ${lines.filter((l) => l.unsure).length} unsure lines, ${asked} stretches asked, ${changed} words changed by the conversation.`,
        ...notes,
      ],
    },
  });
}

main().catch((error) => {
  say({ failed: { message: error instanceof Error ? error.message : String(error) } });
  process.exitCode = 1;
});
