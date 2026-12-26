// @vitest-environment jsdom
// The project page's one main button is the next step, on a real engine's recorded answers (lib/fixtures/show-studio-api.json).
import { act } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { PLUGINS } from "@/lib/plugin-loader";
import answers from "@/lib/fixtures/show-studio-api.json";
import { inProjectOf, nameOf, openStudio, ownerAnswers, type Answers, type OpenStudio } from "@/test-studio";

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
    await until(() => host.textContent!.includes("To review"), "the clips");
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

describe("Start editing", () => {
  /** The recorded project as `kind`, the recorded video in it, and no edit yet. */
  const fresh = (kind: string): Answers => {
    const { projects } = inProjectOf(kind, false)["/api/projects-list"] as { projects: { name: string }[] };
    return {
      ...show(null, true),
      ...ownerAnswers,
      "/api/compositions": [],
      "/api/projects-list": { projects: projects.map((p) => (p.name === "e2e-show" ? { ...p, folders: [{ name: "gig", recordings: 1 }], compositions: [] } : p)) },
    };
  };
  const button = (host: HTMLElement, name: string) => [...host.querySelectorAll<HTMLElement>("button,a")].find((b) => nameOf(b) === name);

  it.each([
    ["blank", ["Start editing"]],
    ["trailer", ["Start editing"]],
    ["show", ["Find clips"]],
    // A plug-in's kind keeps its own main button; the public app has no plug-in, and no such kind.
    ...(PLUGINS.some((p) => p.id === "producer-tools") ? [["tutorial", ["Film a recipe"]] as const] : []),
  ] as const)("is offered in a %s", async (kind, main) => {
    page = await openStudio(fresh(kind), PAGE);
    const { host, until } = page;
    const start = (await until(() => button(host, "Start editing"), "Start editing")) as HTMLButtonElement;
    await until(() => !start.disabled, "Start editing to press");
    await until(() => mains(host).length > 0, "the main button");
    expect(mains(host).map(textOf)).toEqual(main);
  });

  it.each(["blank", "trailer"])("goes on with the edit a %s has", async (kind) => {
    page = await openStudio({ ...fresh(kind), "/api/compositions": answers["/api/compositions"], ...inProjectOf(kind, false), "/api/compositions/e2e-cut/cuts": cuts }, PAGE);
    const { host, until } = page;
    const go = await until(() => button(host, "Continue editing"), "Continue editing");
    expect(go.getAttribute("href")).toContain("e2e-cut");
  });

  /** The library held back, as while a big one is first read: the engine then knows which recordings are the project's, and can read one. */
  const held: Answers = {
    "/api/library": new Promise(() => {}),
    "/api/projects/e2e-show/recordings": { recordings: [{ path: "gig/clip.mp4", kind: "video" }, { path: "gig/poster.jpg", kind: "image" }] },
    "/api/library/recordings/gig/clip.mp4": { ...answers["/api/library"].folders[0]!.recordings[0]!, width: 1080, height: 1920 },
  };

  it.each([
    ["blank", "Start editing"],
    ["show", "Find clips"],
  ])("a %s has its next step while the library is held back", async (kind, main) => {
    page = await openStudio({ ...fresh(kind), ...held }, PAGE);
    const { host, until } = page;
    await until(() => mains(host).length > 0, "the main button");
    expect(mains(host).map(textOf)).toEqual([main]);
  });

  it.each([
    ["the library read", {}, { width: 1920, height: 1080 }],
    ["the library held back", held, { width: 1080, height: 1920 }],
  ])("makes the edit in the project with its video, and opens it: %s", async (_, change: Answers, shape) => {
    page = await openStudio({ ...fresh("blank"), ...change }, PAGE);
    const { host, until } = page;
    const start = (await until(() => button(host, "Start editing"), "Start editing")) as HTMLButtonElement;
    await until(() => !start.disabled, "Start editing to press");
    const answer = globalThis.fetch;
    const sent: { address: string; body: unknown }[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method !== "POST") return answer(input, init);
      sent.push({ address: String(input), body: JSON.parse(String(init.body)) });
      return new Response(JSON.stringify(answers["/api/compositions/e2e-cut"]), { status: 201, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    await act(async () => start.click());
    await until(() => window.location.hash.includes("e2e-cut"), "the edit");
    expect(sent.slice(0, 2)).toEqual([
      { address: expect.stringMatching(/\/api\/compositions$/), body: { name: "e2e-show", title: "e2e-show", project: "e2e-show", role: "film", shots: [], ...shape } },
      { address: expect.stringMatching(/\/recordings$/), body: { recordings: [{ recording: "gig/clip.mp4" }] } },
    ]);
  });
});
