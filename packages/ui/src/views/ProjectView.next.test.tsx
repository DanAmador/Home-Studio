// @vitest-environment jsdom
// The project page's one main button is the next step, on a real engine's recorded answers (lib/fixtures/show-studio-api.json).
import { act } from "react";
import { afterEach, describe, expect, it } from "vitest";
import answers from "@/lib/fixtures/show-studio-api.json";
import { nameOf, openStudio, type Answers, type OpenStudio } from "@/test-studio";

let page: OpenStudio | null = null;
afterEach(async () => {
  await page?.close();
  page = null;
});

const PAGE = "#/:compositions?project=e2e-show";
const EXPORTS = { exports: [], total: 0 };
const cuts = answers["/api/compositions/e2e-cut/cuts"];
/** The recorded show with its one clip in `state` (null: none), and with the recorded folder in it or not. */
const show = (state: string | null, footage: boolean): Answers => ({
  "/api/compositions/e2e-cut/cuts": { ...cuts, ranges: state ? cuts.ranges.map((r) => ({ ...r, state })) : [] },
  "/api/projects-list": {
    projects: answers["/api/projects-list"].projects.map((p) => (p.name === "e2e-show" ? { ...p, folders: footage ? [{ name: "gig", recordings: 1 }] : [] } : p)),
  },
  ...Object.fromEntries(["limit=500", "limit=500&lineage=true", "state=done&limit=500", "limit=30"].map((q) => [`/api/exports?${q}`, EXPORTS])),
  "/api/workflow-runs?project=e2e-show": [],
});
const mains = (host: HTMLElement) => [...host.querySelectorAll<HTMLElement>("[data-variant=default]")];
const textOf = (el: Element) => (el.textContent ?? "").trim();

describe("the project page's main button is the next step", () => {
  it.each([
    ["no footage", show(null, false), "Add videos", null],
    ["footage", show(null, true), "Find clips", null],
    ["clips waiting", show("proposed", true), "Review 1 clip", "tab=cuts"],
    ["clips waiting and no footage in the project", show("proposed", false), "Review 1 clip", "tab=cuts"],
    ["clips kept", show("approved", true), "Export 1 clip", "tab=cuts"],
  ] as const)("%s: %s", async (_, change, word, goes) => {
    page = await openStudio(change, PAGE);
    const { host, until } = page;
    const main = await until(() => mains(host)[0], word);
    expect(mains(host).map(textOf)).toEqual([word]);
    if (goes) expect(main.getAttribute("href")).toContain(goes);
    // The Next bar went: the step is said once.
    expect(host.textContent).not.toMatch(/Next:/);
  });

  it("has no main button on the tab it leads to, where the clip's own buttons are", async () => {
    page = await openStudio(show("proposed", true), `${PAGE}&tab=cuts`);
    const { host, until } = page;
    await until(() => host.textContent!.includes("Keep all") || host.textContent!.includes("Approve all"), "the clips");
    expect(mains(host).map(textOf)).not.toContain("Review 1 clip");
  });

  it("keeps Find clips and Runs behind the menu while clips wait", async () => {
    page = await openStudio(show("proposed", true), PAGE);
    const { host, until } = page;
    const more = await until(() => [...host.querySelectorAll("button")].find((b) => nameOf(b) === "More"), "More");
    await act(async () => {
      more.focus();
      more.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    const items = await until(() => {
      const all = [...document.querySelectorAll("[role=menuitem]")].map(textOf);
      return all.length > 0 && all;
    }, "the menu");
    expect(items.some((t) => /^Find clips/.test(t))).toBe(true);
    expect(items.some((t) => /^Runs/.test(t))).toBe(true);
    expect([...host.querySelectorAll("[role=tab]")].map(textOf).some((t) => /^Runs/.test(t))).toBe(false);
  });
});
