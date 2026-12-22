import { describe, expect, it } from "vitest";
import type { Page } from "playwright-core";
import type { Vocabulary, WebProvider, WebRecipe } from "../src/browser";

/**
 * A web recipe in the shape an app's tour takes: a throwaway product made in
 * `setup`, opened in `stage`, two parameters on camera. It only has to typecheck.
 */
type Params = { move: number; after: number };
type Made = { productId: string };

const explorerTour = {
  about: "A product's details, from its project in the explorer.",
  parameters: [
    { name: "move", type: { kind: "number", min: 1 }, default: 18 },
    { name: "after", type: { kind: "number", min: 0 }, default: 12 },
  ],
  check: (params) => (params.move < 1 ? [{ code: "invalid_parameter", parameter: "move", message: "move must be at least 1." }] : []),
  async setup({ url }) {
    return { value: { productId: `made-at-${url}` }, teardown: async () => undefined };
  },
  async stage(page, { url, setup }) {
    await page.goto(`${url}/projects/${setup.productId}`);
  },
  async film(camera, { params }) {
    await camera.hold(32);
    await camera.beat("point-details").moveTo(camera.page.getByTestId("details"), { frames: params.move });
    await camera.beat("click-details").click({ after: params.after });
    await camera.until(() => camera.frame > 60);
  },
  read: () => ({ route: location.pathname }),
  regions: () => ({ details: document.querySelector('[data-testid="details"]') }),
} satisfies WebRecipe<Params, Made>;

/** A helper as an app's e2e suite writes it: plain Playwright on a page. */
async function requestReview(page: Page, email: string): Promise<void> {
  await page.getByRole("button", { name: "Request review" }).click();
  await page.getByLabel("Reviewer").fill(email);
}

const words: Vocabulary = (who, page) => (who.startsWith("step:") ? page.getByTestId("step").nth(Number(who.slice(5)) - 1) : null);
words.nameOf = (who) => (who === "play" ? "the Play button" : undefined);

/** A provider in the shape an app's takes: a product from a sample, two places, a helper verb and a command verb. */
const provider = {
  apps: { composer: "http://localhost:4200", viewer: "http://localhost:4300" },
  fixtures: {
    parameters: [{ name: "sample", type: { kind: "text" }, default: "airscrew" }],
    async setup({ params }) {
      return { value: { productId: `from-${String(params.sample)}`, instructionId: "i-1" }, teardown: async () => undefined };
    },
  },
  places: [
    { id: "product", title: "Product details", app: "composer", route: "/explorer/product/:productId/:tab?", params: [{ name: "tab", type: { kind: "text" } }] },
    {
      id: "workshop",
      title: "Workshop",
      app: "composer",
      route: "/workshop/:instructionId",
      async open(page, { url }) {
        await page.goto(url);
      },
    },
  ],
  verbs: {
    "request-review": { title: "Request a review", fields: [{ name: "email", type: { kind: "text" }, required: true }], run: (page, a) => requestReview(page, String(a.email)) },
    "select-step": {
      title: "Select",
      who: "step",
      async run(page, a) {
        await page.evaluate((who) => (window as unknown as { select(who: string): void }).select(who), a.who);
      },
      settled: () => document.querySelector("[data-busy]") === null,
      subject: (a, page) => page.getByTestId(a.who),
    },
  },
  vocabulary: words,
  state: () => ({ route: location.pathname }),
  catalog: async () => ({ kinds: { step: { title: "Step", nameBy: "number" } }, entries: [] }),
} satisfies WebProvider<{ productId: string; instructionId: string }>;

describe("WebProvider", () => {
  it("takes a provider written the way a web producer writes one", () => {
    expect(Object.keys(provider.verbs)).toEqual(["request-review", "select-step"]);
  });
});

describe("WebRecipe", () => {
  it("takes a recipe written the way a web producer writes one", () => {
    expect(explorerTour.about).toMatch(/explorer/);
  });
});
