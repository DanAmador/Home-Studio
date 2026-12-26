// @vitest-environment jsdom
// The title's menu, opened in the whole app on a real engine's recorded answers.
import { act } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { controlsIn, inProjectOf, nameOf, openStudio, ownerAnswers, type Answers, type OpenStudio } from "@/test-studio";

let studio: OpenStudio | null = null;
afterEach(async () => {
  await studio?.close();
  studio = null;
});

async function titleMenu(change?: Answers): Promise<string[]> {
  studio = await openStudio(change);
  const { host, until } = studio;
  // The recordings come after the project list and the configuration, which say whose studio this is.
  await until(() => host.querySelector("[data-word], [data-recording]"), "the script's words or the recordings");
  const title = await until(() => controlsIn(host).find((c) => nameOf(c) === "E2E cut, menu"), "the title");
  await act(async () => void title.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
  await until(() => document.querySelector("[role=menuitem]"), "the title's menu");
  return [...document.querySelectorAll("[role=menuitem]")].map((i) => (i.textContent ?? "").trim());
}

const SHOW = ["Rename", "Make a copy…", "Move to project…", "History", "HomeStudio's settings…"];

describe("the title's menu", () => {
  it("on a show names no films, formulas or workflows", async () => {
    const items = await titleMenu();
    expect(items).toEqual(SHOW);
    expect(items.join(" ")).not.toMatch(/film|footage|formula|workflow|recipe|camera|continuous/i);
  });

  it("has everything in the owner's configuration", async () => {
    const items = await titleMenu(ownerAnswers);
    expect(items).toEqual(expect.arrayContaining([...SHOW, "Settings", "Run a workflow on it…"]));
    expect(items.join(" ")).toMatch(/formula/i);
    expect(items.join(" ")).toMatch(/continuous/i);
  });

  it("has everything on a trailer, in the comedian configuration too", async () => {
    expect(await titleMenu(inProjectOf("trailer", false))).toContain("Run a workflow on it…");
  });
});
