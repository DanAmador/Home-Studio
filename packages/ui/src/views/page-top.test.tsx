// @vitest-environment jsdom
// Where the window stands as pages change, on the whole app and a real engine's recorded answers.
import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { openStudio, type OpenStudio } from "@/test-studio";

let page: OpenStudio | null = null;
let y = 0;
beforeEach(() => {
  y = 0;
  history.replaceState(null, "", "#/:projects");
  sessionStorage.clear();
  // jsdom has no layout: the window holds the place it is sent to.
  vi.spyOn(window, "scrollY", "get").mockImplementation(() => y);
  vi.spyOn(window, "scrollTo").mockImplementation(((_: number, top: number) => void (y = top)) as typeof window.scrollTo);
});
afterEach(async () => {
  await page?.close();
  page = null;
  vi.restoreAllMocks();
});

const linkTo = (host: HTMLElement, href: string) => host.querySelector<HTMLAnchorElement>(`main a[href="${href}"]`);
const PROJECT = "#/:compositions?project=e2e-show";

it("a new page opens at its top, and Back returns to where you were", async () => {
  page = await openStudio({}, "#/:projects");
  const { host, until } = page;
  const card = await until(() => linkTo(host, PROJECT), "the project's card");
  y = 640;
  await act(async () => card.click());
  await until(() => host.querySelector("[role=tab]"), "the project page");
  expect(y).toBe(0);

  y = 300;
  await act(async () => history.back());
  await until(() => linkTo(host, PROJECT), "Projects again");
  await until(() => y === 640, "the old place");

  await act(async () => history.forward());
  await until(() => host.querySelector("[role=tab]"), "the project page again");
  await until(() => y === 300, "the place left on the project page");
});

it("a press while Back is still returning wins", async () => {
  page = await openStudio({}, "#/:projects");
  const { host, until } = page;
  const card = await until(() => linkTo(host, PROJECT), "the project's card");
  y = 640;
  await act(async () => card.click());
  await until(() => host.querySelector("[role=tab]"), "the project page");
  await act(async () => history.back());
  await until(() => y === 640, "the old place");
  window.dispatchEvent(new Event("wheel"));
  y = 100;
  await act(async () => new Promise((r) => setTimeout(r, 200)));
  expect(y).toBe(100);
});
