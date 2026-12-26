// @vitest-environment jsdom
// The first page (editor-release 872): each card has a picture of its newest video and says what is next, and the first steps are links
// that tick off, gone after an export. On a real engine's recorded answers (lib/fixtures/show-studio-api.json, exported-show-api.json).
import { act } from "react";
import { afterEach, describe, expect, it } from "vitest";
import answers from "@/lib/fixtures/show-studio-api.json";
import exported from "@/lib/fixtures/exported-show-api.json";
import editor from "@/lib/fixtures/configuration-editor.json";
import { openStudio, type Answers, type OpenStudio } from "@/test-studio";

let page: OpenStudio | null = null;
afterEach(async () => {
  await page?.close();
  page = null;
});

const DONE = "/api/exports?state=done&limit=500";
const base: Answers = { "/api/configuration": editor, [DONE]: answers["/api/exports?limit=30"] };
const [show, gig, sample] = answers["/api/projects-list"].projects;
const recording = answers["/api/library"].folders[0]!.recordings[0]!;
const list = (...projects: unknown[]): Answers => ({ "/api/projects-list": { projects } });

const open = async (change: Answers = {}, hash = "#/:projects") => (page = await openStudio({ ...base, ...change }, hash));
const cards = (host: HTMLElement) => [...host.querySelectorAll<HTMLElement>("ul[aria-label=Projects] > li:not([aria-hidden])")];
const card = (host: HTMLElement, name: string) => cards(host).find((c) => c.querySelector("a")?.textContent === name)!;
const nextOf = (c: Element | undefined) => c?.querySelector("[data-status]")?.textContent ?? "";
const allSay = (p: OpenStudio, count: number) => p.until(() => cards(p.host).length === count && cards(p.host).every((c) => /^Next: \S/.test(nextOf(c))), "what is next on every card");
const steps = (host: HTMLElement) => [...host.querySelectorAll<HTMLAnchorElement>("section[aria-label='First steps'] li a[href]")];
const ticked = (host: HTMLElement) => steps(host).map((a) => a.textContent!.includes("(done)"));

describe("a project's card", () => {
  it("has a picture when the project has a video, and says what is next", async () => {
    const p = await open(list(show, gig, sample, { ...sample, name: null, id: null, kind: undefined }));
    await allSay(p, 4);
    // The show plays the video of another folder: its picture is that video's.
    for (const name of [show!.name, gig!.name]) await p.until(() => card(p.host, name).querySelector("img")?.getAttribute("src")?.startsWith(recording.thumbnail), `a picture on ${name}`);
    expect(card(p.host, sample!.name).querySelector("img")).toBeNull();
    expect(cards(p.host).map(nextOf)).toEqual(["Next: review the clips", "Next: start editing", "Next: add videos", "Next: put these in a project"]);
  });

  it("says what is next while the library is still being read for the first time, and gets its picture after", async () => {
    let arrive!: (library: unknown) => void;
    const p = await open({ ...list(show, gig, sample), "/api/library": new Promise((yes) => (arrive = yes)) });
    await allSay(p, 3);
    const said = ["Next: review the clips", "Next: start editing", "Next: add videos"];
    expect(cards(p.host).map(nextOf)).toEqual(said);
    expect(card(p.host, gig!.name).querySelector("img")).toBeNull();
    await act(async () => arrive(answers["/api/library"]));
    await p.until(() => card(p.host, gig!.name).querySelector("img"), "its picture");
    expect(cards(p.host).map(nextOf)).toEqual(said);
  });

  it("shows the newest video, not a newer photo or a missing file", async () => {
    const other = (file: string, addedAt: string, more = {}) => ({ ...recording, path: `gig/${file}`, file, addedAt, thumbnail: `/thumb/${file}`, ...more });
    const recordings = [recording, other("new.mp4", "2026-12-24T00:00:00Z"), other("photo.jpg", "2026-12-25T00:00:00Z", { kind: "image" }), other("gone.mp4", "2026-12-26T00:00:00Z", { missing: true })];
    const p = await open({ ...list(gig), "/api/library": { folders: [{ name: "gig", recordings, project: null }] } });
    await p.until(() => card(p.host, "gig")?.querySelector("img")?.getAttribute("src")?.startsWith("/thumb/new.mp4"), "the newest video's picture");
  });

  it("has a picture when its edit opens on a title card, and a newer edit is still empty", async () => {
    const cut = answers["/api/compositions/e2e-cut"];
    const title = { ...cut.shotsInOrder[0]!, slot: "title", recording: null, authored: true };
    const made = answers["/api/compositions"][0]!;
    const p = await open({
      ...list({ ...show, compositions: ["later", made.name] }),
      "/api/compositions": [{ ...made, name: "later", shots: 0, updatedAt: "2026-12-26T00:00:00Z" }, made],
      "/api/compositions/e2e-cut": { ...cut, shotsInOrder: [title, ...cut.shotsInOrder] },
    });
    await p.until(() => card(p.host, show!.name)?.querySelector("img")?.getAttribute("src")?.startsWith(recording.thumbnail), "its video's picture");
  });

  it("says to continue an edit, and to open what is exported", async () => {
    const edit = { ...answers["/api/compositions"][0]!, role: "film" };
    let p = await open({ ...list({ ...show, kind: "blank", cuts: 0 }), "/api/compositions": [edit] });
    await allSay(p, 1);
    expect(nextOf(cards(p.host)[0])).toBe("Next: continue editing");
    await p.close();
    p = await open(exported as Answers);
    await allSay(p, exported["/api/projects-list"].projects.length);
    expect(nextOf(card(p.host, "e2e-show"))).toBe("Next: open the exports");
    expect(card(p.host, "e2e-show").textContent).toMatch(/Exported .* ago|Exported just now|Exported in the future/);
  });
});

describe("the first steps", () => {
  it("are three links in an empty store, and the first opens New project", async () => {
    const p = await open({ ...list(), "/api/compositions": [], "/api/library": { folders: [] } });
    await p.until(() => steps(p.host).length, "the steps");
    expect(steps(p.host).map((a) => a.querySelector(".font-medium")!.textContent)).toEqual(["Add your videos", "Edit", "Export"]);
    expect(ticked(p.host)).toEqual([false, false, false]);
    await act(async () => steps(p.host)[0]!.click());
    await p.until(() => p.host.querySelector("input[name=kind]"), "New project");
  });

  it("tick off as they are done, and go on in the project", async () => {
    let p = await open({ ...list(gig, sample), "/api/compositions": [] });
    await p.until(() => steps(p.host).length, "the steps");
    expect(ticked(p.host)).toEqual([true, false, false]);
    expect(steps(p.host)[1]!.getAttribute("href")).toContain("project=gig");
    await p.close();
    const edit = { ...answers["/api/compositions"][0]!, role: "film", project: "gig" };
    p = await open({ ...list({ ...gig, compositions: [edit.name] }, sample), "/api/compositions": [edit] });
    await p.until(() => steps(p.host).length, "the steps");
    expect(ticked(p.host)).toEqual([true, true, false]);
    expect(steps(p.host)[2]!.getAttribute("href")).toBe(`#/:projects/gig/${edit.name}`);
  });

  it("are gone after an export", async () => {
    const p = await open(exported as Answers);
    await allSay(p, exported["/api/projects-list"].projects.length);
    expect(steps(p.host)).toEqual([]);
    expect(p.host.querySelector("section[aria-label='First steps']")).toBeNull();
  });
});
