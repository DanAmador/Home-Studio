import Ajv2020 from "ajv/dist/2020.js";
import type { CheckedCase, ProposedCase, VariationsRequest } from "@homestudio/contract/api";

/** A case's name names its shot folder, so it is what the store and the shots folder accept. */
const CASE_NAME = "^[a-z0-9]+(-[a-z0-9]+)*$";
const MAX_CASES = 8;

/** The answer a variations session must give, passed to the CLI as `--json-schema`. */
export const CASES_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["cases"],
  properties: {
    cases: {
      type: "array",
      minItems: 1,
      maxItems: MAX_CASES,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["name", "set", "why"],
        properties: {
          name: { type: "string", pattern: CASE_NAME, maxLength: 60, description: "kebab-case; it names the case's shot" },
          set: { type: "object", description: "parameter → value, only what changes from the current values" },
          why: { type: "string", description: "one sentence" },
        },
      },
    },
  },
} as const;

const validate = new Ajv2020({ allErrors: false }).compile(CASES_SCHEMA);

/** The proposed cases, or why the answer doesn't fit the schema, in words. */
export function parseCases(output: unknown): ProposedCase[] | string {
  if (output === undefined) return "the session answered without the structured output";
  if (!validate(output)) {
    const e = validate.errors?.[0];
    return e ? `${e.instancePath || "the answer"} ${e.message ?? "is invalid"}` : "the answer is invalid";
  }
  const cases = (output as { cases: ProposedCase[] }).cases;
  const names = cases.map((c) => c.name);
  const twice = names.find((name, i) => names.indexOf(name) !== i);
  return twice ? `two cases are named "${twice}"` : cases;
}

/** The first turn: the task, the facts, and how to find out more. Short, so the session spends itself on the recipe. */
export function variationsPrompt(input: VariationsRequest): string {
  return [
    `Propose 3 to ${MAX_CASES} cases that vary the recipe "${input.recipe}" of the HomeStudio producer "${input.producer}" toward what the owner asked for:`,
    "",
    `> ${input.prompt.trim().replaceAll("\n", "\n> ")}`,
    "",
    "The recipe's current parameter values:",
    JSON.stringify(input.values, null, 2),
    ...(input.fromShot ? ["", `The owner started from the shot "${input.fromShot}"; read it with the \`shots\` tool (its \`id\`).`] : []),
    "",
    "How to work:",
    "- Use the homestudio MCP tools. Call `recipe` first (with the recipe's name) for the parameters, their types and rules.",
    "- `catalog` gives the names a parameter can take; `shots` shows what earlier shots did (with an `id`, one shot in full).",
    "- Read, Grep and Glob in this folder (the producer's project) to learn what a parameter really does.",
    "- `check` a case's parameters (the current values with the case's changes) before you propose it.",
    "",
    "Answer with the structured output only. For each case: `name` in kebab-case (it names the case's shot),",
    "`set` with only the parameters it changes from the current values, and `why` in one sentence.",
  ].join("\n");
}

/** The fix-up turn when the answer didn't fit the schema. */
export function schemaFixPrompt(why: string): string {
  return `Your answer didn't fit the schema: ${why}. Answer again with every case in the structured output.`;
}

/** The fix-up turn when cases failed the producer's check: each problem, by case and parameter. */
export function checkFixPrompt(failing: CheckedCase[]): string {
  const problems = failing.flatMap((c) =>
    (c.check?.problems ?? []).map((p) => `- case "${c.name}", ${p.parameter === null ? "the recipe" : `parameter "${p.parameter}"`}: ${p.message}`),
  );
  return [
    "The producer's check refused some cases:",
    ...problems,
    "",
    "Correct them (use `check` to verify) and answer again with every case, the ones that passed too, in the structured output.",
  ].join("\n");
}
