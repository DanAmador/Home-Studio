import type { ProviderCatalog, Vocabulary, WebProvider } from "@homestudio/contract/browser";
import { dragOnPad, saveName } from "../../e2e/form.helper";

/** The test site's words for a thing to click on: `step:3`, `play`, `save`. */
const vocabulary: Vocabulary = (who, page) => {
  const [kind, value] = who.split(":");
  if (kind === "step") return page.locator(`[data-step="${value}"]`);
  if (kind === "play") return page.locator("#play");
  if (kind === "save") return page.locator("#save");
  return null;
};

type Fixture = { user: string; formId: string };

/** What the test site offers: two places, a helper verb, a command verb, its state, a value type a verb's field names and a catalog of steps, and of the screen a film's page shows. */
export default {
  valueTypes: [{ name: "stepPose", title: "Pose", about: "How the step's row is turned.", fields: [{ name: "turn", title: "Turn", type: { kind: "number" } }] }],
  fixtures: {
    parameters: [{ name: "user", title: "User", type: { kind: "text" }, default: "Ada" }],
    async setup({ params }) {
      return { value: { user: String(params.user), formId: "form" }, teardown: async () => undefined };
    },
  },
  places: [
    {
      id: "steps",
      title: "Steps",
      route: "/steps.html",
      async open(page, { url }) {
        await page.goto(url);
        await page.locator("body[data-ready=yes]").waitFor({ state: "attached" });
      },
    },
    // Its route's :formId comes from the fixture.
    { id: "form", title: "The form", about: "A name to save.", route: "/:formId.html", params: [{ name: "tab", type: { kind: "text" } }] },
  ],
  verbs: {
    // A helper verb: the e2e suite's own helper, one line.
    "save-name": {
      title: "Save the name",
      about: "Types a name and saves it",
      fields: [{ name: "name", title: "Name", type: { kind: "text" }, required: true }],
      run: (page, a, fixture) => saveName(page, String(a.name ?? fixture.user)),
    },
    // A helper that takes positions, as main's dragOnCanvas does: where in the pad the drag starts and how far it goes.
    "draw-on-pad": {
      title: "Draw on the pad",
      fields: [
        { name: "startX", title: "From x", type: { kind: "number", unit: "px" }, required: true },
        { name: "startY", title: "From y", type: { kind: "number", unit: "px" }, required: true },
        { name: "deltaX", title: "By x", type: { kind: "number", unit: "px" } },
        { name: "deltaY", title: "By y", type: { kind: "number", unit: "px" } },
      ],
      run: (page, a) => dragOnPad(page, { startX: Number(a.startX), startY: Number(a.startY), deltaX: Number(a.deltaX ?? 0), deltaY: Number(a.deltaY ?? 0) }),
    },
    // A command verb: the app does it by other means, so the pointer goes to its subject and presses, and the app says when it's settled.
    "pick-step": {
      title: "Pick",
      who: "step",
      // A field typed by the provider's own value type, as an app's view verb's pose is.
      fields: [{ name: "pose", title: "Pose", type: { kind: "value", name: "stepPose" } }],
      async run(page, a) {
        await page.evaluate((n) => (window as unknown as { pick(n: number): void }).pick(n), Number(a.who.split(":")[1]));
      },
      settled: () => !(window as unknown as { picking?: boolean }).picking,
      subject: (a, page) => page.locator(`[data-step="${a.who.split(":")[1]}"]`),
    },
  },
  vocabulary,
  // A click is named by a locator or a point, which a new version of the app moves: not version-proof.
  residueOf: (a) => (a.do === "click" ? "locator" : null),
  state: () => ({ path: location.pathname }),
  // Its steps always; given a film's page, the screen it shows too (and a fixture user called Broken fails it).
  catalog: async ({ page, fixture }): Promise<ProviderCatalog> => {
    const steps = ["Kick", "Snare", "Hi-hat", "Clap"].map((title, i) => ({ kind: "step", id: `step:${i + 1}`, title, text: null, tags: [], facts: {}, picture: null }));
    if (!page) return { kinds: { step: { title: "Step", nameBy: "number" } }, entries: steps };
    if (fixture?.user === "Broken") throw new Error("the page can't be read");
    const screen = await page.evaluate(() => ({ path: location.pathname, title: document.title }));
    return {
      kinds: { step: { title: "Step", nameBy: "number" }, screen: { title: "Screen", nameBy: "screen:<its path>" } },
      entries: [...steps, { kind: "screen", id: `screen:${screen.path}`, title: screen.title, text: null, tags: [], facts: { user: fixture?.user }, picture: null }],
    };
  },
} satisfies WebProvider<Fixture>;
