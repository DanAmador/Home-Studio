// Claude in the edit (editor-release 862), with the suite's stand-in assistant (fake-claude.mjs) on the real engine: it changes a clip
// with a real tool and the answer's Undo takes that back, and an answer that never comes says why in one line with one button.
import { afterAll, beforeAll, expect, inject, it } from "vitest";
import type { Browser } from "playwright-core";
import type { CompositionDetail } from "@homestudio/contract/api";
import { compositionHref } from "../src/lib/route";
import { expectScreen, launch, newScreen, openScreen } from "./screen";
import { call, planClaude, SEED } from "./studio";

const studio = inject("studio");
const NAME = "claude-panel";
let browser: Browser;

beforeAll(async () => {
  browser = await launch();
  await call(studio.url, "POST", "compositions", { name: NAME, title: "Claude panel", shots: [], width: 320, height: 180 });
  await call(studio.url, "POST", `compositions/${NAME}/recordings`, { recording: `${SEED.folder}/${SEED.file}` });
});
afterAll(async () => {
  await browser?.close();
  planClaude(studio.root, [{ output: {} }]);
});

const edit = () => call<CompositionDetail>(studio.url, "GET", `compositions/${NAME}`);
const clip = async () => (await edit()).shotsInOrder[0]!;

async function openPanel() {
  const screen = await newScreen(browser);
  await openScreen(screen, studio.url, `${compositionHref(NAME)}?claude=1`, "More in Work with Claude", "claude-panel-empty");
  return { screen, page: screen.page, panel: screen.page.locator('aside[aria-label="Claude"]') };
}

it("changes the picked clip from an example, and the answer's Undo takes it back", async () => {
  const was = await clip();
  planClaude(studio.root, [{ call: { tool: "set_scene_speed", args: { name: NAME, slot: was.slot, rate: 1.5 } } }]);
  const { screen, page, panel } = await openPanel();
  await page.locator(`[data-clip="${was.slot}"]`).first().click();
  await expectScreen(screen, "Try one of these on the clip you picked", "claude-panel-clip");
  await panel.getByRole("button", { name: "Play the clip I picked one and a half times as fast." }).click();
  const undo = panel.getByRole("button", { name: "Undo this turn" });
  await undo.waitFor({ timeout: 60_000 });
  expect((await clip()).seconds).toBeCloseTo(was.seconds / 1.5, 1);
  await expectScreen(screen, "Undo this turn", "claude-panel-changed");
  await undo.click();
  await expectScreen(screen, "Turn undone");
  expect((await clip()).seconds).toBe(was.seconds);
}, 120_000);

it("says why no answer came, in one line with one button, as the engine really words it", async () => {
  planClaude(studio.root, [{ exit: 1 }, { error: "You've hit your session limit · resets 3pm (Europe/Berlin)" }, { hang: true }]);
  await call(studio.url, "DELETE", `compositions/${NAME}/conversation`);
  const { screen, panel } = await openPanel();
  const last = panel.locator("[data-turn]").last();
  await panel.getByRole("button", { name: "Take out the ums" }).click();
  await expectScreen(screen, "Claude didn't finish its answer.", "claude-panel-silent");
  await last.getByRole("button", { name: "Try again" }).click();
  await expectScreen(screen, "Claude has reached its usage limit, which resets at 3pm (Europe/Berlin).", "claude-panel-limit");
  // It had used a tool before the limit, so its session goes on from there.
  await last.getByRole("button", { name: "Continue" }).click();
  await panel.getByRole("button", { name: "Stop Claude" }).click();
  await expectScreen(screen, "You stopped Claude.", "claude-panel-stopped");
  // Planned only now: the stand-in may have been stopped before it counted that message.
  planClaude(studio.root, [{ error: "Not logged in · Please run /login" }]);
  await last.getByRole("button", { name: "Try again" }).click();
  await expectScreen(screen, "Claude isn't signed in.", "claude-panel-signed-out");
  expect((await last.getByRole("button").allTextContents()).filter((t) => !t.startsWith("Details"))).toEqual([expect.stringContaining("Sign in to Claude Code")]);
}, 120_000);
