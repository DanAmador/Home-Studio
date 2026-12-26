// axe-core over the show path (763): Projects, Library, the project page, Clips, the studio, Settings and Setup, as the full app
// shows them and as a comedian's does. A serious or critical issue fails, naming its rule and the elements.
import { createRequire } from "node:module";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import type { Browser, Page } from "playwright-core";
import type { AxeResults } from "axe-core";
import exported from "../src/lib/fixtures/exported-show-api.json";
import { claudeHref, compositionHref, exportsHref, libraryHref, partsHref, projectClipsHref, projectHref, projectsHref } from "../src/lib/route";
import { SETUP_PAGE } from "../../app/src/setup-page";
import { SEED } from "./studio";
import { launch, newScreen, openScreen } from "./screen";

const { url } = inject("studio");
const axe = createRequire(import.meta.url).resolve("axe-core/axe.min.js");
let browser: Browser;

beforeAll(async () => {
  browser = await launch();
});
afterAll(async () => {
  await browser?.close();
});

async function serious(page: Page): Promise<string[]> {
  // What slides or fades in is judged once it has stopped.
  await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== "running" || a.effect?.getTiming().iterations === Infinity));
  await page.addScriptTag({ path: axe });
  const found = await page.evaluate(() => (window as unknown as { axe: { run: () => Promise<AxeResults> } }).axe.run());
  return found.violations
    .filter((v) => v.impact === "serious" || v.impact === "critical")
    .map((v) => `${v.id} (${v.impact}): ${v.nodes.slice(0, 6).map((n) => `${n.target.join(" ")} ${n.html.slice(0, 200)}`).join(" | ")}`);
}

const PAGES: [name: string, href: string, mustShow: string | RegExp][] = [
  ["Projects", projectsHref, SEED.project],
  ["Library", libraryHref(), SEED.file],
  ["the project page", projectHref(SEED.project), SEED.title],
  ["Clips", projectClipsHref(SEED.project), "To review"],
  ["the studio", compositionHref(SEED.composition, SEED.project), SEED.words[1]],
  ["Work with Claude", claudeHref(SEED.composition), "Take out the ums"],
  ["the shared parts", partsHref, "Who is on stage"],
  ["Exports", exportsHref(), "1 video exported"],
  ["an opened export", exportsHref(exported["/api/exports?limit=500"].exports[0]!.id), "Export again"],
];

// The seed studio has exported nothing: the two Exports screens are drawn from what a real engine answered after it had,
// with a failed one beside it.
const DONE = exported["/api/exports?limit=500"].exports[0]!;
const FAILED = { ...DONE, id: "job-failed", job: "job-failed", cut: "another", state: "failed", render: null, file: null, error: "boom" };

describe.each(["everything", "comedian"])("no serious or critical axe issue (%s)", (configuration) => {
  async function open(href: string, mustShow: string | RegExp, name: string) {
    const screen = await newScreen(browser);
    if (configuration === "comedian") await screen.page.route("**/api/configuration", (route) => route.fulfill({ json: { id: "comedian", ownerTools: false } }));
    if (name.includes("xport")) {
      await screen.page.route(/\/api\/exports\?limit=/, (route) => route.fulfill({ json: { exports: [DONE, FAILED], total: 2 } }));
      await screen.page.route(`**/api/exports/${DONE.id}`, (route) => route.fulfill({ json: DONE }));
    }
    await openScreen(screen, url, href, mustShow, `axe-${configuration}-${name.replaceAll(" ", "-")}`);
    return screen.page;
  }

  it.each(PAGES)("on %s", async (name, href, mustShow) => {
    expect(await serious(await open(href, mustShow, name))).toEqual([]);
  });

  it("on Settings", async () => {
    const page = await open(projectsHref, SEED.project, "settings");
    await page.locator("header button[title^='Settings']").click();
    await page.getByRole("dialog").getByText("Storage", { exact: true }).first().waitFor();
    await page.getByRole("dialog").locator("details").evaluateAll((all) => all.forEach((d) => ((d as HTMLDetailsElement).open = true)));
    expect(await serious(page)).toEqual([]);
  });
});

it("no serious or critical axe issue on Setup", async () => {
  const { page } = await newScreen(browser);
  await page.setContent(SETUP_PAGE);
  expect(await serious(page)).toEqual([]);
});
