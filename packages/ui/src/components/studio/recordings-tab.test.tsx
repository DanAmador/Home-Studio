// @vitest-environment jsdom
// Media shows the files first (editor-by-hand 849): full names, pictures and lengths, at most three controls before them,
// and everything used rarely behind one menu. On the whole studio, fed the library a real engine answered.
import { act } from "react";
import { afterEach, describe, expect, it } from "vitest";
import answers from "@/lib/fixtures/show-studio-api.json";
import { controlsIn, nameOf, openStudio, ownerAnswers, type Answers, type OpenStudio } from "@/test-studio";

const [folder] = answers["/api/library"].folders;
/** The recorded video again, under names a camera gives. */
const takes = ["take-1.mp4", "take-2.mp4"].map((file) => ({ ...folder!.recordings[0]!, path: `gig/${file}`, file, thumbnail: `/api/library/recordings/gig/${file}/thumbnail` }));
const holding = (recordings: unknown[]): Answers => ({
  "/api/library": { folders: recordings.length ? [{ ...folder, recordings }] : [] },
  "/api/projects-list": { projects: answers["/api/projects-list"].projects.map((p) => (p.name === "e2e-show" ? { ...p, picks: takes.map((r) => ({ kind: "recording", recording: r.path })) } : p)) },
});

let studio: OpenStudio | undefined;
afterEach(async () => {
  await studio?.close();
  studio = undefined;
});

/** The Media panel of the studio, once `shows` is in it. */
async function media(change: Answers, shows: string) {
  studio = await openStudio(change);
  const { host, until } = studio;
  const tab = await until(() => controlsIn(host).find((c) => c.getAttribute("role") === "tab" && nameOf(c) === "Media"), "the Media tab");
  await act(async () => (tab as HTMLElement).click());
  return until(() => [host.querySelector("[role=tabpanel]")].find((p) => p?.textContent?.includes(shows)), shows);
}

const named = (root: ParentNode, name: string) => controlsIn(root).find((c) => nameOf(c) === name) as HTMLElement | undefined;

/** Opens the menu behind `trigger` as a keyboard does, and gives what it offers. */
async function menuOf(trigger: HTMLElement) {
  await act(async () => void trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
  const menu = await studio!.until(() => document.querySelector("[role=menu]"), "the menu");
  return [...menu.querySelectorAll("[role^=menuitem]")].map((i) => i.textContent!.trim());
}

describe.each([
  ["a comedian's show", {}],
  ["the owner's studio", ownerAnswers],
])("Media in %s", (_name, config) => {
  it("shows each file's full name, picture and length after at most three controls", async () => {
    const panel = await media({ ...config, ...holding(takes) }, "take-2.mp4");
    const rows = [...panel.querySelectorAll("[data-recording]")];
    expect(rows.map((r) => r.querySelector("[title^='gig/']")!.textContent)).toEqual(["take-1.mp4", "take-2.mp4"]);
    for (const row of rows) {
      expect(row.querySelector("img")?.getAttribute("src")).toContain("thumbnail");
      expect(row.textContent).toContain("0:06");
    }
    const before = controlsIn(panel).filter((c) => c.compareDocumentPosition(rows[0]!) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(before.map(nameOf)).toHaveLength(3);
    expect(before.map(nameOf)).toEqual(expect.arrayContaining(["More for Media", "Add"]));
  });

  it("says in one line that there is nothing yet, with the button", async () => {
    const panel = await media({ ...config, ...holding([]) }, "yet.");
    expect(named(panel, "Add")).toBeDefined();
    expect(panel.querySelector("input:not([type=file])")).toBeNull();
  });
});

it("keeps the owner's other lists and preps behind the one menu, and leads back to the files", async () => {
  const panel = await media({ ...ownerAnswers, ...holding(takes) }, "take-1.mp4");
  const offered = await menuOf(named(panel, "More for Media")!);
  expect(offered).toEqual(expect.arrayContaining(["Whole library", "Scenes", "Compositions", "HyperFrames", "Get files ready", "Choose the folder"]));
  await act(async () => [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((i) => i.textContent === "Compositions")!.click());
  expect(panel.querySelector("h2")!.textContent).toBe("Compositions");
  expect(panel.querySelector("[data-recording]")).toBeNull();
  await act(async () => named(panel, "Back to the files")!.click());
  expect(panel.querySelector("h2")!.textContent).toBe("Media");
  expect(panel.querySelectorAll("[data-recording]")).toHaveLength(2);
});
