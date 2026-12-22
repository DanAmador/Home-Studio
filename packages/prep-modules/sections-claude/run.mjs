// The command of the sections.claude prep module: reads a PrepRequest on stdin, asks the agent for the recording's
// sections once, and writes them as the segments body to outputs.sections, answering in the prep contract's JSON lines.
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { askAgent, checkAnswer, jsonOf, linesOf, promptFor, SectionsError, segmentsOf, spansOf, withMore, withSpeakers, wordsOf } from "./sections.mjs";

const say = (line) => console.log(JSON.stringify(line));
const json = async (input) => JSON.parse(await readFile(input.file, "utf8"));

async function main() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const request = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  const { inputs, params, outputs, tools } = request;
  const out = outputs?.sections;
  if (!out || !inputs?.words) throw new SectionsError("The request has no words input and sections output.");
  if (!Array.isArray(tools?.agent) || tools.agent.length === 0) {
    say({ skipped: { reason: "No agent is configured (the engine's config.agent), and sections are found by asking one." } });
    return;
  }
  let words = wordsOf(await json(inputs.words));
  if (words.length === 0) {
    say({ skipped: { reason: "The recording has no words to split into sections." } });
    return;
  }
  if (inputs.segments) words = withSpeakers(words, (await json(inputs.segments)).filter((s) => s && Number.isFinite(s.start) && Number.isFinite(s.end)));
  const spans = withMore(inputs.spans ? spansOf(await json(inputs.spans)) : [], params.moreSpans);
  const handle = params.markerHandle || inputs.spans?.query || (inputs.spans ? "span" : "");
  const { sentences, lines } = linesOf(words, handle && spans.length > 0 ? [{ handle, spans }] : [], { gap: params.gap });

  say({ progress: { phase: "asking", detail: `${lines.length} lines` } });
  const prompt = promptFor({ ...params, handle: handle && spans.length > 0 ? handle : "", lines, hasSpeakers: Boolean(inputs.segments), performer: params.performer, cast: params.cast, nested: params.nested === true });
  const text = await askAgent(tools.agent, prompt, { model: params.model || undefined, signal: AbortSignal.timeout(params.agentSeconds * 1000) });

  say({ progress: { phase: "checking" } });
  const { sections, notes } = checkAnswer(jsonOf(text), { sentences, kinds: params.kinds, cast: params.cast, nested: params.nested === true });
  // The track's id is the sidecar's name: `clip.mp4.bits.json.part` makes "bits".
  const base = path.basename(out).replace(/\.part$/, "").replace(/\.json$/, "");
  const file = path.basename(request.recording.path);
  const prefix = base.startsWith(`${file}.`) ? base.slice(file.length + 1) : base;
  const { segments, snapped } = segmentsOf(sections, { sentences, spans, snap: params.snapToSpanEnd && spans.length > 0, label: params.label, prefix, minSeconds: params.minSeconds, maxSeconds: params.maxSeconds, flagSeconds: params.flagSeconds ?? 0, kindInTitle: params.kindInTitle === true });
  await writeFile(out, `${JSON.stringify(segments, null, 1)}\n`);
  const flagged = segments.filter((s) => s.attrs.tooShort || s.attrs.tooLong).length;
  const long = segments.filter((s) => s.attrs.long).length;
  say({ done: { labels: { sections: [params.label] }, notes: [`${segments.length} ${params.label}${segments.length === 1 ? "" : "s"} in ${lines.length} lines.`, ...(snapped > 0 ? [`${snapped} ended on the ${handle} after them.`] : []), ...(flagged > 0 ? [`${flagged} outside ${params.minSeconds}-${params.maxSeconds} s.`] : []), ...(long > 0 ? [`${long} over ${params.flagSeconds} s.`] : []), ...notes] } });
}

main().catch((error) => {
  say({ failed: { message: error instanceof SectionsError ? error.message : `sections.claude: ${error?.stack ?? error}` } });
  // Not process.exit: it can end the process before the line above is out of the pipe.
  process.exitCode = 1;
});
