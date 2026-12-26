// @vitest-environment jsdom
// While the engine reads the library after a start (editor-release 856), every page says so and how far it is, and stops saying it by itself.
import { afterEach, describe, expect, it } from "vitest";
import { openStudio, type Answers, type OpenStudio } from "@/test-studio";

let page: OpenStudio | null = null;
afterEach(async () => {
  await page?.close();
  page = null;
});
const line = (host: HTMLElement) => host.querySelector("[data-testid=library-reading]");

describe("the library being read", () => {
  it.each(["#/:projects", "#/:library", "#/:compositions", "#/:exports"])("is said with how far it is on %s, until it's read", async (hash) => {
    const answers: Answers = { "/api/library-reading": { reading: { done: 40, total: 201 } } };
    // `openStudio` copies the answers, so what changes is inside one of them.
    const said = answers["/api/library-reading"] as { reading: unknown };
    page = await openStudio(answers, hash);
    const { host, until } = page;
    await until(() => line(host)?.textContent === "Reading your library: 40 of 201", "how far the reading is");
    said.reading = { done: 0, total: null };
    await until(() => line(host)?.textContent === "Reading your library", "the reading without a count");
    said.reading = null;
    await until(() => !line(host), "the page without the line");
  });
});
