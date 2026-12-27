// The editor's words on a real sound-row edit and a real text mention (850).
import { afterAll, beforeAll, expect, inject, it } from "vitest";
import type { Browser } from "playwright-core";
import type { CompositionDetail } from "@homestudio/contract/api";
import { compositionHref } from "../src/lib/route";
import { expectScreen, launch, newScreen, openScreen } from "./screen";
import { call, SEED } from "./studio";

const studio = inject("studio");
const name = "editor-words";
let browser: Browser;

beforeAll(async () => {
  browser = await launch();
  await call(studio.url, "POST", "compositions", { name, title: "Editor words", shots: [], width: 320, height: 180 });
  const detail = await call<CompositionDetail>(studio.url, "POST", `compositions/${name}/recordings`, { recording: `${SEED.folder}/${SEED.file}` });
  await call(studio.url, "PUT", `compositions/${name}/cues`, {
    slot: detail.shotsInOrder[0]!.slot,
    cue: { id: "say", kind: "caption", target: null, crop: { x: 0, y: 0, w: 1, h: 1 }, pad: 0, mark: null, start: 1, duration: 1.5, text: "HELLO THERE", textAt: "middle" },
  });
});

afterAll(async () => {
  await browser?.close();
});

it("names an actual sound row change and the mention picker and chip in plain words", async () => {
  const screen = await newScreen(browser);
  const { page } = screen;
  await openScreen(screen, studio.url, compositionHref(name), "Voice");
  await page.getByRole("button", { name: "Voice", exact: true }).click();
  const changed = page.waitForResponse((response) => response.request().method() === "PATCH" && response.url().endsWith("/audio/tracks/1") && response.ok());
  await page.getByRole("switch", { name: "Mute", exact: true }).click();
  const detail = (await (await changed).json()) as CompositionDetail;
  expect(detail.audio.tracks[0]?.muted).toBe(true);
  expect(detail.history?.undo).toBe("track A1");
  await page.getByRole("button", { name: "Undo", exact: true }).hover();
  await expectScreen(screen, "Undo sound row A1", "sound-row-undo");

  await page.getByRole("button", { name: "Talk to Claude" }).click();
  const input = page.getByPlaceholder("Ask Claude");
  await input.fill("@say");
  const option = page.getByRole("option", { name: /@say/ });
  await option.waitFor();
  expect(await option.innerText()).toContain("text or effect");
  await option.click();
  const chip = page.locator('[data-mention="cue"]');
  await chip.waitFor();
  expect(await chip.getAttribute("title")).toBe("text or effect");
  await input.fill("Another @say");
  await option.waitFor();
  await expectScreen(screen, "text or effect", "mentions");
});
