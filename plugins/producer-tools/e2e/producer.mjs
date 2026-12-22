// A producer for the end-to-end suite: one recipe, answered by the operation named last on its command line (the command
// adapter's protocol). It never films; the suite writes the one take it opens.
import { readFileSync } from "node:fs";

const op = process.argv.at(-1);
const input = op === "check" || op === "film" ? readFileSync(0, "utf8") : "";
const say = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);
const RECIPE = {
  name: "intro",
  about: "A title card that slides in.",
  needs: { ui: false, stage: null },
  parameters: [
    { name: "title", about: "What the card says.", type: { kind: "text" }, default: "Hello" },
    { name: "seconds", about: "How long it holds.", type: { kind: "number", min: 1, max: 10 }, default: 3 },
  ],
};

if (op === "describe") say({ contract: 1, producer: "e2e-producer", commit: null, recipes: [RECIPE], valueTypes: [] });
else if (op === "catalog") say({ contract: 1, producer: "e2e-producer", commit: null, hash: "none", kinds: {}, entries: [] });
else if (op === "status") say({ ready: true, refusal: null, detail: null });
else if (op === "check") say({ ok: JSON.parse(input || "{}").recipe === RECIPE.name, problems: [] });
else if (op === "film") say({ outcome: { state: "failed", code: "stage_failed", message: "The e2e producer does not film." } });
else process.exit(2);
