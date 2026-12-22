// Generates src/generated.ts from the schema. The schema is the source of truth;
// this file is never edited by hand. `pnpm test` fails when it has drifted.
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { compile } from "json-schema-to-typescript";

const here = (p) => fileURLToPath(new URL(p, import.meta.url));

export async function generate() {
  const schema = JSON.parse(await readFile(here("../schema/homestudio.schema.json"), "utf8"));
  return compile(schema, "HomeStudioContract", {
    unreachableDefinitions: true,
    additionalProperties: true,
    bannerComment:
      "/* Generated from schema/homestudio.schema.json by scripts/generate.mjs. Do not edit. */",
    style: { singleQuote: false, semi: true },
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await writeFile(here("../src/generated.ts"), await generate());
  console.log("wrote src/generated.ts");
}
