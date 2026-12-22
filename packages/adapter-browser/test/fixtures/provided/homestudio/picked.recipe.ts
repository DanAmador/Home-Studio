import type { WebRecipe } from "@homestudio/contract/browser";
import { ACTION_TYPE, perform, play, POINT_TYPE, type Action } from "@homestudio/adapter-browser/performance";
import provider from "./provider";

/** A recipe written the way one made from a performance is, its schedule played through the provider: a step picked unfilmed in its stage, then a pick and a click on camera. */
export default {
  about: "Picks a step by the app's own command, then plays it.",
  parameters: [
    {
      name: "schedule",
      type: { kind: "values", name: "webAction" },
      default: [
        { t: 0.2, who: "step:3", do: "pick-step" },
        { t: 1.5, who: "play", do: "click" },
      ],
    },
  ],
  valueTypes: [ACTION_TYPE, POINT_TYPE],
  async stage(page, context) {
    await context.open!(page);
    // A fixture user called Lost is staged with a click on a who the provider has no word for.
    const lost = (context.fixture as { user?: string } | undefined)?.user === "Lost";
    await perform(page, [{ who: "step:2", do: "pick-step" }, ...(lost ? [{ who: "nowhere", do: "click" }] : [])], provider, { fixture: context.fixture });
  },
  film: (camera, { params, fixture }) => play(camera, { name: "picked", schedule: [] }, provider, params.schedule as Action[], { fixture }),
  read: () => ({
    active: Number(document.querySelector<HTMLElement>(".step.active")?.dataset.step ?? 0),
    status: document.getElementById("status")!.textContent,
  }),
} satisfies WebRecipe<Record<string, unknown>>;
