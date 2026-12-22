import { readFileSync } from "node:fs";
import type { WebRecipe } from "@homestudio/contract/browser";
import { fromPerformance, perform, take, type Performance, type Vocabulary } from "@homestudio/adapter-browser/performance";

/** The test site's steps page, filmed from a performance of it as a take of two clips: the converter's one line, the producer's vocabulary, and a recipe around them. */
const steps = fromPerformance(JSON.parse(readFileSync(new URL("./steps.recording.json", import.meta.url), "utf8")) as Performance);

/** This producer's words for what's on its page: `step:3`, `field:note`, `play`, `pad`. */
const vocabulary: Vocabulary = (who, page) => {
  const [kind, value] = who.split(":");
  if (kind === "step") return page.locator(`[data-step="${value}"]`);
  if (kind === "field") return page.locator(`#${value}`);
  if (kind === "play") return page.locator("#play");
  if (kind === "pad") return page.locator("#pad");
  return null;
};
/** Its own name for a key, over what the page calls it: the note field's aria-label is just "Note". */
vocabulary.nameOf = (who) => (who === "field:note" ? "the note field" : undefined);

export default {
  about: steps.about,
  parameters: steps.parameters,
  valueTypes: steps.valueTypes,
  async stage(page, { url }) {
    await page.goto(`${url}/steps.html`);
    await page.locator("body[data-ready=yes]").waitFor({ state: "attached" });
    await perform(page, steps.stage, vocabulary);
  },
  film: (camera, { params }) => take(camera, steps, vocabulary, params),
  read: () => ({
    active: Number(document.querySelector<HTMLElement>(".step.active")?.dataset.step ?? 0),
    typed: (document.getElementById("note") as HTMLInputElement).value,
    status: document.getElementById("status")!.textContent,
    from: document.getElementById("pad")!.dataset.from ?? null,
    to: document.getElementById("pad")!.dataset.to ?? null,
  }),
} satisfies WebRecipe<Record<string, unknown>>;
