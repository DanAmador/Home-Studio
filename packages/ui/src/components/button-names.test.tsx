// @vitest-environment jsdom
// How many controls a show's studio has at rest: the whole app drawn on a real engine's recorded answers.
import { act } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { controlsIn, inProjectOf, isContent, nameOf, openStudio, ownerAnswers, type Answers, type OpenStudio } from "@/test-studio";
import answers from "@/lib/fixtures/show-studio-api.json";

let studio: OpenStudio | null = null;
afterEach(async () => {
  await studio?.close();
  studio = null;
});

async function atRest(change?: Answers): Promise<string[]> {
  studio = await openStudio(change);
  const { host, until } = studio;
  await until(() => host.querySelector("[data-word]"), "the script's words");
  // The captions have a row only once it is asked for (View, Show captions): the clips say the timeline is there.
  await until(() => host.querySelector("[data-clip]"), "the clips");
  await until(() => controlsIn(host).some((c) => nameOf(c) === "Export"), "Export");
  // A resize handle was on screen before it took the focus (763): a keyboard's way to drag, not one more control.
  // A notice comes and goes (a slow machine has time to ask for something nobody recorded): its button isn't one of the screen's.
  return controlsIn(host).filter((c) => !isContent(c) && c.getAttribute("role") !== "separator" && !c.closest("[role=alert]")).map(nameOf);
}

/** What the one calm screen has at rest: the play row, the tools and a lock for each row came to stay (editor-by-hand 846). It was 20 before; it is not to grow. */
const MOST = 40;

describe("a show's studio at rest", () => {
  it("has 40 controls or fewer in the comedian configuration, each with a name", async () => {
    const names = await atRest();
    expect(names.length, names.join("\n")).toBeLessThanOrEqual(MOST);
    expect(names.filter((n) => !n)).toEqual([]);
    expect(names).toEqual(expect.arrayContaining(["Script", "Media", "Text", "Audio", "Talk to Claude", "Export", "Undo", "Split"]));
  });

  it("is the same before the show's first cut, while the engine still guesses its project blank", async () => {
    const names = await atRest(inProjectOf("blank", true));
    expect(names.length, names.join("\n")).toBeLessThanOrEqual(MOST);
  });

  it("keeps everything in the owner's configuration", async () => {
    const names = await atRest(ownerAnswers);
    expect(names.length).toBeGreaterThan(30);
    expect(names).toEqual(expect.arrayContaining(["Languages", "Zoom in", "Zoom out"]));
  });
});

describe("the Media rail", () => {
  /** The recorded library with a sound beside the show's video, both picked for its project. */
  const { folders } = answers["/api/library"];
  const withSound = {
    "/api/library": { folders: folders.map((f) => ({ ...f, recordings: [...f.recordings, { ...f.recordings[0]!, path: "gig/laughs.wav", file: "laughs.wav", kind: "audio" }] })) },
    "/api/projects-list": { projects: answers["/api/projects-list"].projects.map((p) => (p.name === "e2e-show" ? { ...p, picks: ["clip.mp4", "laughs.wav"].map((f) => ({ kind: "recording", recording: `gig/${f}` })) } : p)) },
  };

  /** The files listed, and what the panel's ⋯ offers, once the library has answered. */
  async function media(change?: Answers) {
    studio = await openStudio(change);
    const { host, until } = studio;
    const tab = await until(() => controlsIn(host).find((c) => c.getAttribute("role") === "tab" && nameOf(c) === "Media"), "the Media tab");
    await act(async () => (tab as HTMLElement).click());
    const rail = await until(() => host.querySelector("[aria-label=Library]"), "the rail");
    await until(() => rail.textContent?.includes("clip.mp4"), "the show's video");
    const more = controlsIn(host).find((c) => nameOf(c) === "More for Media")!;
    await act(async () => void more.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    const menu = await until(() => document.querySelector("[role=menu]"), "the menu");
    return { files: host.querySelector("[role=tabpanel]")!.textContent ?? "", menu: menu.textContent ?? "" };
  }

  it("lists videos only on a show", async () => {
    const { files, menu } = await media(withSound);
    expect(files).toContain("clip.mp4");
    for (const gone of ["laughs.wav", "Recipes", "Scenes", "HyperFrames", "Compositions", "Get files ready"]) expect(files + menu).not.toContain(gone);
  });

  it("still has the owner's sections in their configuration", async () => {
    const { files, menu } = await media({ ...ownerAnswers, ...withSound });
    expect(files).toContain("laughs.wav");
    for (const kept of ["Scenes", "HyperFrames", "Compositions"]) expect(menu).toContain(kept);
  });
});
