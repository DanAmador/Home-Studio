// @vitest-environment jsdom
// An imported finished video, in the whole app: trying to edit its clips says one line by the timeline, with the way on.
import { act } from "react";
import { afterEach, expect, it } from "vitest";
import answers from "@/lib/fixtures/show-studio-api.json";
import { controlsIn, nameOf, openStudio, type OpenStudio } from "@/test-studio";

let studio: OpenStudio | null = null;
afterEach(async () => {
  await studio?.close();
  studio = null;
});

const AT = "/api/compositions/e2e-cut";
const made = answers[AT];
const imported = { ...made, source: { producer: "t", path: "films/launch", commit: null } };
const press = (key: string) => act(async () => void window.dispatchEvent(new KeyboardEvent("keydown", { key, code: `Key${key.toUpperCase()}`, bubbles: true, cancelable: true })));
const click = (el: Element) => act(async () => void el.dispatchEvent(new MouseEvent("click", { bubbles: true })));
const line = (host: HTMLElement) => [...host.querySelectorAll("[role=alert]")].find((x) => x.textContent!.includes("imported finished"));
const button = (host: HTMLElement, name: string) => controlsIn(host).find((c) => nameOf(c) === name);

async function open(more: Record<string, unknown> = {}) {
  studio = await openStudio({ [AT]: imported, ...more });
  await studio.until(() => studio!.host.querySelector("[data-word]"), "the script's words");
  return studio;
}

it("says so when a split or a new text is tried, and lets go of it", async () => {
  const { host, until } = await open();
  expect(line(host)).toBeUndefined();
  for (const key of ["s", "t"]) {
    await press(key);
    expect((await until(() => line(host), `the line after ${key}`)).textContent).toContain("This video was imported finished, so its clips stay as they are.");
    await click(button(host, "Dismiss")!);
    expect(line(host)).toBeUndefined();
  }
  await click(await until(() => button(host, "Split"), "Split"));
  expect(line(host)).toBeDefined();
});

it("is made editable from the line", async () => {
  const { host, until } = await open({ [`${AT}/adopt`]: made });
  await press("s");
  await click(await until(() => button(host, "Make it editable"), "the way on"));
  await until(() => !line(host), "the line gone");
  await press("t");
  expect(line(host)).toBeUndefined();
});

it("says why when it can't be made editable, and offers it no more", async () => {
  const { host, until } = await open();
  await press("s");
  await click(await until(() => button(host, "Make it editable"), "the way on"));
  await until(() => host.textContent!.includes("Nothing recorded for") && !button(host, "Make it editable"), "the reason alone");
  // Said once: the app's own notice of a failure leaves it to the line.
  await act(async () => void (await new Promise((r) => setTimeout(r, 50))));
  expect(document.body.textContent!.split("Nothing recorded for /api/compositions/e2e-cut/adopt")).toHaveLength(2);
});
