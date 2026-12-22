// The command of the speakers.sherpa prep module: reads a PrepRequest on stdin, finds who spoke when in the recording's
// 16 kHz sound with sherpa-onnx, and writes the speakers as the segments body to outputs.speakers, answering in the
// prep contract's JSON lines. The words are only read, to find the off-mic ones.
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { speakerModels } from "./models.mjs";
import { SpeakersError, segmentsOf, sherpaDiarizer, sherpaPackage, offMicSpans, wavSamples, wordLevels, wordsOf } from "./speakers.mjs";

const say = (line) => console.log(JSON.stringify(line));

async function main() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const request = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  const { inputs, params, outputs } = request;
  const out = outputs?.speakers;
  if (!out || !inputs?.audio || !inputs?.words) throw new SpeakersError("The request has no audio and words inputs and speakers output.");

  const fetch = [!params.segmentationModel && "segmentation", !params.embeddingModel && "embedding"].filter(Boolean);
  if (fetch.length) say({ progress: { phase: "models", detail: "the speaker models, from the store's models folder (fetched there the first time)" } });
  const fetched = fetch.length ? await speakerModels(request.models, fetch) : {};
  const segmentation = params.segmentationModel || fetched.segmentation;
  const embedding = params.embeddingModel || fetched.embedding;
  for (const model of [segmentation, embedding]) if (!existsSync(model)) throw new SpeakersError(`The model ${model} is missing.`);
  const words = wordsOf(JSON.parse(await readFile(inputs.words.file, "utf8")));
  const samples = wavSamples(await readFile(inputs.audio.file));
  const seconds = samples.length / 16000;

  say({ progress: { phase: "loading", detail: `${Math.round(seconds)} s of sound` } });
  const diarize = sherpaDiarizer(sherpaPackage(params.sherpaDir), { segmentation, embedding, count: params.count, threshold: params.threshold, minSpeech: params.minSpeech, minSilence: params.minSilence, threads: params.threads });
  say({ progress: { phase: "diarizing", detail: params.count ? `${params.count} speakers` : "finding the speakers" } });
  const turns = diarize(samples);

  say({ progress: { phase: "levels" } });
  const { spans, median } = offMicSpans(words, wordLevels(words, samples), { db: params.offMicDb, gap: params.minSilence });
  // The track's id is the sidecar's name: `clip.mp4.speakers.json.part` makes "speakers".
  const base = path.basename(out).replace(/\.part$/, "").replace(/\.json$/, "");
  const file = path.basename(request.recording.path);
  const prefix = base.startsWith(`${file}.`) ? base.slice(file.length + 1) : base;
  const { segments, labels, talked } = segmentsOf(turns, spans, { gap: params.minSilence, minSpeech: params.minSpeech, minShare: params.minShare, prefix });
  await writeFile(out, `${JSON.stringify(segments, null, 1)}\n`);
  const speakers = labels.filter((l) => l !== "room");
  say({
    done: {
      labels: { speakers: labels },
      notes: [
        `${speakers.length} speaker${speakers.length === 1 ? "" : "s"} in ${Math.round(seconds)} s: ${speakers.map((l) => `${l} ${Math.round(talked[l])} s`).join(", ") || "none heard"}.`,
        ...(median === null ? [] : [`${spans.length} off-mic stretch${spans.length === 1 ? "" : "es"} (more than ${params.offMicDb} dB under the median word, ${median} dB; the threshold is unverified).`]),
      ],
    },
  });
}

main().catch((error) => {
  say({ failed: { message: error instanceof SpeakersError ? error.message : `speakers.sherpa: ${error?.stack ?? error}` } });
  // Not process.exit: it can end the process before the line above is out of the pipe.
  process.exitCode = 1;
});
