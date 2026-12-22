import type { LineKind, LinesAnswer } from "@homestudio/contract/api";
import type { Inputs, Ref, RunContext, StepDef } from "../nodes";
import { said } from "./pick-units";
import { one, port, r3, schema, text } from "./shared";

type PlacedLine = LinesAnswer["lines"][number];

const STEPS_ANSWER = {
  type: "object",
  properties: {
    steps: {
      type: "array",
      items: {
        type: "object",
        properties: {
          title: { type: "string", minLength: 1 },
          from: { type: "string", minLength: 1 },
          to: { type: "string", minLength: 1 },
        },
        required: ["title", "from", "to"],
        additionalProperties: false,
      },
    },
  },
  required: ["steps"],
  additionalProperties: false,
};

/**
 * Distinct ids across every scene of a composition: keeps the line's own id when unique, and qualifies
 * collisions by scene slot (`<slot>:<id>`) so multi-scene compositions never collide in fan-out keys.
 */
function uniqueLineIds(lines: readonly PlacedLine[]): Map<PlacedLine, string> {
  const counts = new Map<string, number>();
  for (const l of lines) counts.set(l.id, (counts.get(l.id) ?? 0) + 1);
  const seen = new Set<string>();
  const out = new Map<PlacedLine, string>();
  for (const l of lines) {
    const base = (counts.get(l.id) ?? 0) > 1 && l.slot ? `${l.slot}:${l.id}` : l.id;
    let id = base;
    for (let n = 2; seen.has(id); n++) id = `${base}-${n}`;
    seen.add(id);
    out.set(l, id);
  }
  return out;
}

const timeOf = (l: PlacedLine): { from: number; to: number } => {
  const from = typeof l.at === "number" ? l.at : l.start;
  const to = typeof l.until === "number" ? l.until : l.end;
  return { from: r3(from), to: r3(to) };
};

const bitRef = (source: string, id: string, from: number, to: number, title: string, file: string, pins: { from: string; to: string }): Ref => ({
  kind: "bit",
  id,
  data: { source, from, to, title, file, pins },
});

/**
 * Turns a composition's timed lines into bits for Mark cuts: directly from lines of `kind` when present,
 * or by asking Claude to group action (or word) lines into titled steps when none exist and `prompt` is given.
 */
export async function run(inputs: Inputs, params: Record<string, unknown>, { call, ask }: RunContext): Promise<Inputs> {
  const composition = one(inputs, "composition");
  const kind = (text(params.kind) ?? "step") as LineKind;
  const prompt = text(params.prompt);
  const kinds = kind === "step" ? "step,action" : `${kind},action`;
  const answer = (await call("script_lines", { name: composition.id, kinds })) as LinesAnswer;
  const all = answer.lines ?? [];
  const ofKind = all.filter((l) => {
    if (l.kind !== kind) return false;
    const { from, to } = timeOf(l);
    return Number.isFinite(from) && Number.isFinite(to) && to > from;
  });
  if (ofKind.length > 0) {
    const ids = uniqueLineIds(ofKind);
    const bits = ofKind.map((l) => {
      const { from, to } = timeOf(l);
      return bitRef(composition.id, ids.get(l)!, from, to, l.text, l.file, { from: l.id, to: l.id });
    });
    return { bits };
  }
  if (!prompt) return { bits: [] };

  let sourceLines = all.filter((l) => l.kind === "action");
  if (sourceLines.length === 0) {
    const words = (await call("script_lines", { name: composition.id, kinds: "word" })) as LinesAnswer;
    sourceLines = (words.lines ?? []).filter((l) => l.kind === "word");
  }
  if (sourceLines.length === 0) return { bits: [] };
  if (!ask) throw new Error(`The composition "${composition.id}" has no ${kind} lines, a prompt is given, and no agent is configured to answer it.`);

  const ids = uniqueLineIds(sourceLines);
  const byId = new Map(sourceLines.map((l) => [ids.get(l)!, l]));
  const formatted = sourceLines
    .map((l) => {
      const { from, to } = timeOf(l);
      return `${ids.get(l)} | ${from.toFixed(3)}s–${Math.max(from, to).toFixed(3)}s | ${l.text}`;
    })
    .join("\n");
  const asked = prompt.includes("{lines}") ? prompt.replace(/\{lines\}/g, () => formatted) : `${prompt}\n\n${formatted}`;
  const reply = await ask(asked, STEPS_ANSWER);
  if (!reply.ok) throw new Error(`Claude's step grouping failed: ${reply.error}`);
  const raw = (reply.output as { steps?: unknown } | null)?.steps;
  if (!Array.isArray(raw)) throw new Error(`Claude's answer isn't a list of steps. Claude said: ${said(reply.output)}`);

  const bits: Ref[] = [];
  for (const [i, step] of (raw as { title?: unknown; from?: unknown; to?: unknown }[]).entries()) {
    const title = text(step?.title)?.trim();
    const fromId = text(step?.from);
    const toId = text(step?.to);
    const fromLine = fromId ? byId.get(fromId) : undefined;
    const toLine = toId ? byId.get(toId) : undefined;
    if (!title || !fromLine || !toLine) throw new Error(`steps[${i}] names an unknown line or empty title. Claude said: ${said(reply.output)}`);
    const { from } = timeOf(fromLine);
    const { to } = timeOf(toLine);
    if (!(to > from)) throw new Error(`steps[${i}] (${fromId}..${toId}) has no positive span (${from} to ${to} s). Claude said: ${said(reply.output)}`);
    bits.push(bitRef(composition.id, `step-${i + 1}`, from, to, title, fromLine.file, { from: fromLine.id, to: toLine.id }));
  }
  return { bits };
}

const cutsFromLines: StepDef = {
  id: "cuts-from-lines",
  name: "Cuts from lines",
  summary: "Turns a composition's timed lines into cuts.",
  stage: "find",
  version: "1.0.0",
  about:
    "Turns a composition's timed lines into cuts. Reads the composition's lines of the chosen kind and makes one bit per line from its start to its end, named for its text and pinned to its line. When the composition has none of that kind and a prompt is given, the agent groups its action lines into steps with a title each.",
  takes: [port("composition", "composition", "The composition whose lines become cuts.")],
  makes: [port("bits", "bit", "One bit per line or grouped step, ready for Mark cuts.", true)],
  params: schema({
    kind: { type: "string", enum: ["word", "action", "sound", "step"], default: "step", description: "Which line kind becomes one bit each; step by default." },
    prompt: { type: "string", description: "What Claude is told when the composition has no lines of `kind`, to group its action lines into steps with a title each (`{lines}` is filled in). Empty or omitted: no Claude." },
  }),
  lane: "agent",
  tool: null,
  cache: false,
  family: "choose",
  args: () => ({}),
  outputs: () => {
    throw new Error('The node "cuts-from-lines" runs itself: its outputs are what its run makes.');
  },
  run,
};

export default cutsFromLines;
