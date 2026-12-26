// A new person's first edit (editor-release 855): from nothing at all to an open edit with their two videos on it, in at most four
// clicks once the videos are dropped. On a studio of its own with an empty store; every press is counted where the page hears it.
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, expect, inject, it } from "vitest";
import type { Browser, Page } from "playwright-core";
import type { CompositionDetail, CompositionSummary } from "@homestudio/contract/api";
import { expectScreen, launch, newScreen, openScreen } from "./screen";
import { call, ffmpeg, run, startEmptyStudio } from "./studio";

let studio: Awaited<ReturnType<typeof startEmptyStudio>>;
let browser: Browser;

const PROJECT = "Summer trip";
/** Dropped the other way round: they go on the timeline in the order the project's page lists them, by name. */
const VIDEOS = ["day-1.mp4", "day-2.mp4"];

beforeAll(async () => {
  studio = await startEmptyStudio(inject("studio"));
  browser = await launch();
  for (const [i, name] of VIDEOS.entries()) {
    run(ffmpeg(), ["-loglevel", "error", "-y", "-f", "lavfi", "-i", `testsrc${i ? "2" : ""}=size=640x360:rate=30:duration=${3 + i}`, "-f", "lavfi", "-i", "sine=frequency=440:duration=5", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", path.join(studio.root, name)], studio.root, `Making ${name}`);
  }
});

afterAll(async () => {
  await browser?.close();
  await studio?.stop();
});

/** Files of the computer let go over the page. */
const dropFiles = (page: Page, names: readonly string[]) =>
  page.evaluate(
    (files) => {
      const carried = new DataTransfer();
      for (const f of files) carried.items.add(new File([Uint8Array.from(atob(f.bytes), (c) => c.charCodeAt(0))], f.name, { type: "video/mp4" }));
      const over = document.querySelector("main") ?? document.body;
      for (const type of ["dragenter", "dragover", "drop"]) over.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: carried }));
    },
    names.map((name) => ({ name, bytes: readFileSync(path.join(studio.root, name)).toString("base64") })),
  );

it("goes from an empty store to an open edit with two clips, in at most four clicks after the drop", async () => {
  expect(await call<unknown[]>(studio.url, "GET", "compositions")).toEqual([]);
  const screen = await newScreen(browser);
  const { page } = screen;
  await openScreen(screen, studio.url, "#/:projects", "New project");
  // The first page's steps (872): the first opens New project; each is ticked off once it is done.
  const steps = page.getByRole("region", { name: "First steps" });
  const ticked = () => steps.getByRole("link", { name: "(done)" }).count();
  await expectScreen(screen, "Add your videos", "first-steps-empty");
  expect(await steps.getByRole("link").count()).toBe(3);
  expect(await ticked()).toBe(0);
  await steps.getByRole("link", { name: "Add your videos" }).click();
  await page.getByLabel("Project name").fill(PROJECT);
  // A studio that makes several kinds asks which; one that makes one kind says it.
  const blank = page.locator("input[name=kind][value=blank]");
  if (await blank.count()) await blank.check({ force: true });
  await page.getByRole("button", { name: "Make the project" }).click();
  await expectScreen(screen, "Drop videos here", "first-edit-empty-project");

  await page.evaluate(() => {
    const w = window as unknown as { __clicks: number };
    w.__clicks = 0;
    addEventListener("click", (e) => void (e.isTrusted && w.__clicks++), true);
  });
  await dropFiles(page, [...VIDEOS].reverse());
  const start = page.getByRole("button", { name: "Start editing" });
  await page.locator("button:enabled", { hasText: "Start editing" }).waitFor({ timeout: 60_000 });
  for (const name of VIDEOS) await expectScreen(screen, name);
  const tops = await Promise.all(VIDEOS.map(async (name) => (await page.getByText(name).first().boundingBox())!));
  expect(tops[0]!.y < tops[1]!.y || (tops[0]!.y === tops[1]!.y && tops[0]!.x < tops[1]!.x)).toBe(true);
  await expectScreen(screen, "Start editing", "first-edit-start");
  // Taken, so nothing says it was refused.
  expect(await page.getByText("can't take a dropped file").count()).toBe(0);
  // It is the page's main button.
  expect(await start.getAttribute("data-variant")).toBe("default");
  await start.click();
  await page.waitForURL(/summer-trip/, { timeout: 30_000 });
  await page.locator("[data-joint]").first().waitFor({ timeout: 30_000 });
  await expectScreen(screen, "This video", "first-edit-open");
  expect(await page.evaluate(() => (window as unknown as { __clicks: number }).__clicks)).toBeLessThanOrEqual(4);

  const [made, ...more] = await call<CompositionSummary[]>(studio.url, "GET", "compositions");
  expect(more).toEqual([]);
  expect(made).toMatchObject({ name: "summer-trip", title: PROJECT, project: PROJECT, projectFrom: "meta", width: 1920, height: 1080 });
  const edit = await call<CompositionDetail>(studio.url, "GET", `compositions/${made!.name}`);
  expect(edit.shotsInOrder.map((s) => s.recording)).toEqual(VIDEOS.map((v) => `summer-trip/${v}`));

  // Back on the project's page, the same button goes on with it.
  await openScreen(screen, studio.url, `#/:compositions?project=${encodeURIComponent(PROJECT)}`, "Continue editing", "first-edit-continue");

  // The first page: two steps done, and the project's card has its video's picture and what is next.
  await openScreen(screen, studio.url, "#/:projects", "Next: continue editing");
  expect(await ticked()).toBe(2);
  await page.getByRole("list", { name: "Projects" }).getByRole("listitem").filter({ hasText: PROJECT }).locator("img").waitFor();
  await page.waitForLoadState("networkidle").catch(() => undefined);
  await expectScreen(screen, PROJECT, "first-steps-edited");
});

it("says what is next and starts an edit while the library is still being read", async () => {
  const project = "Long read";
  await call(studio.url, "POST", "projects", { name: project, kind: "blank" });
  await call(studio.url, "PUT", `projects/${encodeURIComponent(project)}/picks`, { add: VIDEOS.map((v) => ({ kind: "recording", recording: `summer-trip/${v}` })) });
  const screen = await newScreen(browser);
  const { page } = screen;
  // Only the library's whole answer is held, as while a big one is first read; everything else is the engine's own.
  await page.route(/\/api\/library$/, () => {});
  await openScreen(screen, studio.url, "#/:projects", "Next: start editing", "library-held-cards");
  await openScreen(screen, studio.url, `#/:compositions?project=${encodeURIComponent(project)}`, "Start editing", "library-held-project");
  await page.locator("button:enabled", { hasText: "Start editing" }).click();
  await page.waitForURL(/long-read/, { timeout: 30_000 });
  await page.locator("[data-joint]").first().waitFor({ timeout: 30_000 });
  await expectScreen(screen, "This video", "library-held-edit");
  const edit = await call<CompositionDetail>(studio.url, "GET", "compositions/long-read");
  expect(edit.shotsInOrder.map((s) => s.recording)).toEqual(VIDEOS.map((v) => `summer-trip/${v}`));
});
