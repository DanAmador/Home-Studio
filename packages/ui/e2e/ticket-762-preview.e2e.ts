import { inject, it } from "vitest";
import { expectScreen, launch, newScreen, openScreen } from "./screen";
import { SEED } from "./studio";

it("captures the comedian studio and clip picker", async () => {
  const { url } = inject("studio");
  const configUrl = url + "/api/configuration";
  const config = await (await fetch(configUrl)).json();
  const configure = async (configuration: string) => {
    const response = await fetch(configUrl + "/switch", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ configuration }) });
    if (!response.ok) throw new Error(await response.text());
  };
  const browser = await launch();
  try {
    await configure("comedian");
    const screen = await newScreen(browser);
    const { page } = screen;
    await openScreen(screen, url, `#/:compositions/${SEED.composition}`, "Pick words in the Script, then Make a clip", "studio-empty-hint");
    const words = page.locator("[data-transcript-panel] [data-word]");
    await words.first().click();
    await words.nth(4).click({ modifiers: ["Shift"] });
    await expectScreen(screen, "Delete these words", "studio-picked-words");
    await openScreen(screen, url, `#/:compositions?project=${SEED.project}`, /^Review \d+ clips?$/);
    // A clip waits, so Find clips is in the page's menu.
    await page.getByRole("button", { name: "More", exact: true }).click();
    await page.getByRole("menuitem", { name: "Find clips" }).click();
    await expectScreen(screen, "List the names as they should appear in captions.", "project-find-clips");
    await page.keyboard.press("Escape");
    await openScreen(screen, url, `#/:compositions?project=${SEED.project}&tab=cuts`, "Keep all", "clips-tab");
  } finally {
    await browser.close();
    await configure(config.id);
  }
});
