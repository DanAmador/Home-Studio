import { expect, type Page } from "@playwright/test";

/** The form page's helpers, as an app's e2e suite writes them: plain Playwright test code, knowing nothing of HomeStudio. */

/** Types a name, saves it, waits for the save's response and the app's own word that it's saved, then settles. */
export async function saveName(page: Page, name: string): Promise<void> {
  await page.getByRole("textbox", { name: "Name" }).fill(name);
  await Promise.all([page.waitForResponse((r) => r.url().endsWith("/api/save")), page.getByRole("button", { name: "Save" }).click()]);
  await expect(page.getByRole("status")).toHaveText(`Saved ${name}`);
  await page.getByLabel("Agree").check();
  await page.waitForTimeout(500);
}

/** Drags across the pad by hand, holding the press while it waits for the app to say it's dragging. */
export async function dragAcrossPad(page: Page): Promise<void> {
  const pad = page.locator("#pad");
  await pad.waitFor();
  const box = (await pad.boundingBox())!;
  await page.mouse.move(box.x + 50, box.y + 50);
  await page.mouse.down();
  await expect(page.getByText("dragging")).toBeVisible();
  await page.mouse.move(box.x + 350, box.y + 150, { steps: 10 });
  await page.mouse.up();
  await expect(page.getByText("dragging")).toBeHidden();
}

/** Drags on the pad as main's `dragOnCanvas` does: the start and the way given as positions in the pad, a frame awaited in the page between the press and the move. */
export async function dragOnPad(page: Page, { startX, startY, deltaX = 0, deltaY = 0 }: { startX: number; startY: number; deltaX?: number; deltaY?: number }): Promise<void> {
  const pad = page.locator("#pad");
  await expect(pad).toBeVisible();
  const box = (await pad.boundingBox())!;
  await page.mouse.move(box.x + startX, box.y + startY);
  await page.mouse.down();
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
  await page.mouse.move(box.x + startX + deltaX, box.y + startY + deltaY, { steps: 10 });
  await page.mouse.up();
}
