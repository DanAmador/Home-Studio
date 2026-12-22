import type { CompositionLines } from "@homestudio/contract/api";
import type { Inputs, RunContext } from "../nodes";
import { said } from "./pick-units";
import type { StepDef } from "../nodes";
import { port, schema } from "./shared";

/**
 * The translate node's own run (speaks-languages 385, ADR 0008): drafts a composition's words in one more language. The
 * language is added when the composition doesn't speak it yet; one Claude call then writes every line that has no words
 * in it, from the composition's own language, and each is set with `set_line`, one change Undo takes back, made by the
 * run's item as every tool a run calls is. A line already written in it, by a person or a run before, is left as it is.
 * With no prompt it only adds the language: its lines play their own language's words until someone writes them.
 */

export const TRANSLATE_PROMPT = `Translate each line below from {from} into {language}. They are the words a viewer reads on screen in a video: captions, titles and labels, each line on its own. Keep as they are: the names of people, products, brands and features (such as Acme or Section View), and numbers. Keep each line break (\\n) where it is, and keep each line about as long as it is. Write plain words: no markup, no quotes around them.
{lines}
Answer JSON only: {"lines": [{"line": n, "text": "the line in {language}"}]}`;

export const TRANSLATE_ANSWER = {
  type: "object",
  properties: {
    lines: { type: "array", items: { type: "object", properties: { line: { type: "integer" }, text: { type: "string" } }, required: ["line", "text"], additionalProperties: false } },
  },
  required: ["lines"],
  additionalProperties: false,
};

/** One line the run wrote: where it is, its own language's words and the new ones. */
export interface Written {
  src: string;
  id: string;
  label: string;
  from: string;
  text: string;
}

/** Words as a line in another language keeps them (`data-text-<language>`, an attribute): no tags, no `<` or `>`, which would end it. */
// ponytail: a line in another language holds words only (ADR 0008); markup in Claude's answer is dropped, its line breaks kept.
const plain = (text: string) => text.replace(/<br\s*\/?>/gi, "\n").replace(/<[^<>]*>/g, "").replace(/[<>]/g, "").trim();

export async function run(inputs: Inputs, params: Record<string, unknown>, { call, ask }: RunContext): Promise<Inputs> {
  const composition = inputs.composition;
  if (!composition || Array.isArray(composition)) throw new Error('Wire one composition into "composition".');
  const name = composition.id;
  const language = typeof params.language === "string" ? params.language.trim().toLowerCase() : "";
  if (!language) throw new Error("Say the language to translate into: `language`, a BCP 47 tag such as es, de or pt-br.");
  const prompt = typeof params.prompt === "string" ? params.prompt.trim() : "";
  let lines = (await call("lines", { name })) as CompositionLines;
  const own = lines.languages[0]!;
  const out = (written: Written[], left: string[] = []): Inputs => ({ composition: { ...composition, data: { ...composition.data, language, written, ...(left.length ? { left } : {}) } } });
  if (language === own) return out([]);
  if (!lines.languages.includes(language)) {
    await call("add_language", { name, language });
    lines = (await call("lines", { name })) as CompositionLines;
  }
  const todo = lines.lines.filter((l) => l.missing.includes(language));
  if (todo.length === 0 || !prompt) return out([]);
  if (!ask) throw new Error("The node has a prompt and no agent is configured to answer it: set `agent` in the config, or empty the prompt to add the language with no words written.");

  const listed = todo.map((l, n) => `${n + 1}. (${l.label}) ${JSON.stringify(l.text[own] ?? "")}`).join("\n");
  const fill = (s: string) => s.replace(/\{from\}/g, own).replace(/\{language\}/g, language).replace("{lines}", () => listed);
  const answer = await ask(fill(prompt), TRANSLATE_ANSWER);
  if (!answer.ok) throw new Error(`Claude's translation into ${language} failed: ${answer.error}`);
  const found = (answer.output as { lines?: unknown } | null)?.lines;
  if (!Array.isArray(found)) throw new Error(`Claude's translation isn't a list of lines. Claude said: ${said(answer.output)}`);
  const by = new Map<number, string>();
  for (const a of found as { line?: unknown; text?: unknown }[]) if (typeof a?.line === "number" && typeof a.text === "string" && plain(a.text)) by.set(a.line, plain(a.text));

  const written: Written[] = [];
  const left: string[] = [];
  for (const [n, l] of todo.entries()) {
    const text = by.get(n + 1);
    if (text === undefined) {
      left.push(`${l.src}#${l.id}`);
      continue;
    }
    await call("set_line", { name, src: l.src, id: l.id, language, text });
    written.push({ src: l.src, id: l.id, label: l.label, from: l.text[own] ?? "", text });
  }
  if (written.length === 0) throw new Error(`Claude wrote none of the ${todo.length} lines in ${language}. Claude said: ${said(answer.output)}`);
  return out(written, left);
}

const translate: StepDef = {
  id: "translate",
  name: "Translate",
  summary: "Drafts the composition's lines in another language.",
  stage: "dress",
  version: "1.0.1",
  about:
    "Drafts the composition's lines in another language. Claude drafts the composition's words in one more language (ADR 0008): the language is added when it doesn't speak it yet, then every line with no words in it is written from its own language in one call, names and product terms kept, each set as one change of the run. A line already written in it is left as it is. The composition it passes on lists each line it wrote (`written`: where, its own words, the new ones). With an empty prompt it only adds the language.",
  takes: [port("composition", "composition", "The composition to translate.")],
  makes: [port("composition", "composition", "The same composition, speaking the language; `data.written` the lines written, `data.left` any Claude left out.")],
  params: schema(
    {
      language: { type: "string", pattern: "^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$", description: "The language to write, a BCP 47 tag: es, de, pt-br." },
      prompt: { type: "string", default: TRANSLATE_PROMPT, description: "What Claude is told, with {from} (its own language), {language} and {lines} (each empty line's own words) filled in. Empty: no Claude, the language is only added." },
    },
    ["language"],
  ),
  lane: "agent",
  tool: null,
  cache: false,
  family: "shape",
  args: () => ({}),
  outputs: () => {
    throw new Error('The node "translate" runs itself: its outputs are what its run makes.');
  },
  run: run,
};

export default translate;
