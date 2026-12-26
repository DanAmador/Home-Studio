// @vitest-environment jsdom
// Every comedian screen rendered on the real engine's recorded answers + real comedian configuration & find-moments workflow.
// Fails if any engine forbiddenWord or internal word (preset, producer, composition, workflow, run id, HyperFrames, recipe) leaks onto screen.
import { readFileSync } from "node:fs";
import path from "node:path";
import { act } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { openStudio, type Answers, type OpenStudio } from "@/test-studio";
import answers from "@/lib/fixtures/show-studio-api.json";
import findMomentsForm from "@/lib/fixtures/find-moments-stand-up-form.json";

const ENGINE = path.resolve(__dirname, "../../engine");
const comedianConfig = JSON.parse(readFileSync(path.join(ENGINE, "configurations/comedian/configuration.json"), "utf8")) as {
  forbiddenWords?: string[];
};
const findMoments: unknown = JSON.parse(readFileSync(path.join(ENGINE, "configurations/parts/workflows/find-moments.json"), "utf8"));

const INTERNAL_WORDS = ["preset", "producer", "composition", "workflow", "run id", "HyperFrames", "recipe"];
const ALL_FORBIDDEN = [...(comedianConfig.forbiddenWords ?? []), ...INTERNAL_WORDS];
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const FORBIDDEN_RE = new RegExp(`\\b(${ALL_FORBIDDEN.map(escapeRe).join("|")})\\b`, "i");

/** Extra GET routes used by non-studio comedian screens, built from the recorded fixture + real engine find-moments workflow. */
const comedianAnswers: Answers = {
  "/api/workflows": [findMoments],
  "/api/workflow-nodes": { nodes: [] },
  "/api/workflows/check": { ok: true, problems: [], notes: [] },
  "/api/workflows/find-moments/plan": { items: [], waiting: [], claude: { calls: 2, cap: 20 } },
  "/api/workflows/find-moments/form": findMomentsForm,
  "/api/workflows/find-moments/form?preset=stand-up": findMomentsForm,
  "/api/workflow-runs?project=e2e-show": [],
  "/api/workflow-runs?project=e2e-show&workflow=find-moments": [],
  "/api/exports": answers["/api/exports?limit=30"],
  "/api/exports?limit=500": answers["/api/exports?limit=30"],
  "/api/exports?limit=500&lineage=true": answers["/api/exports?limit=30"],
  "/api/exports?limit=200": answers["/api/exports?limit=30"],
  "/api/exports?limit=200&lineage=true": answers["/api/exports?limit=30"],
  "/api/exports?limit=100": answers["/api/exports?limit=30"],
  "/api/exports?state=done&limit=500": answers["/api/exports?limit=30"],
  "/api/brands": { brands: [] },
  "/api/prep/bindings": { bindings: [] },
  "/api/prep/preps": { preps: [] },
  "/api/connections": { youtube: { configured: false, connected: false }, hubspot: { configured: false, connected: false } },
  "/api/storage": { free: 50_000_000_000, cacheDir: "/tmp/cache", rows: [] },
  "/api/models": { models: [{ id: "parakeet", name: "Parakeet (English speech)", why: "Turns speech into words and captions.", optional: false, bytes: 670_478_772, here: false, running: false, done: 0, error: null }], line: { state: "offered", models: ["parakeet"], to: "hear the words in your videos", bytes: 670_478_772, done: 0, error: null } },
  "/api/version": { version: "0.1.0", storeVersion: 1 },
  "/api/trash": { items: [] },
};

function visibleText(): string {
  const parts: string[] = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement;
    if (parent?.closest("script,style,[hidden],[aria-hidden=true]")) continue;
    const t = (node.nodeValue ?? "").trim();
    if (t) parts.push(t);
  }
  return parts.join(" ").replace(/\s+/g, " ").trim();
}

function assertPlain(screen: string) {
  const text = visibleText();
  const match = text.match(FORBIDDEN_RE);
  expect(match, `${screen} showed forbidden word “${match?.[0]}” in: ${text.slice(0, 600)}`).toBeNull();
}

let studio: OpenStudio | null = null;
afterEach(async () => {
  await studio?.close();
  studio = null;
});

describe("comedian screens use plain words", () => {
  it("Projects (populated and empty first-run guide)", async () => {
    studio = await openStudio(comedianAnswers, "#/");
    await studio.until(() => visibleText().includes("e2e-show"), "Projects list");
    await studio.until(() => visibleText().includes("needs a one-time download"), "the models notice");
    expect(visibleText()).toMatch(/Download \(6\d\d(\.\d)? MB\)/);
    assertPlain("Projects");
    await studio.close();

    studio = await openStudio({ ...comedianAnswers, "/api/projects-list": { projects: [] } }, "#/");
    await studio.until(() => visibleText().includes("Five steps to your first shorts"), "First-run guide");
    expect(visibleText()).toContain("Export the ones you like");
    assertPlain("Projects (empty first-run)");
  });

  it("Project page tabs and Find clips sheet", async () => {
    studio = await openStudio(comedianAnswers, "#/:compositions?project=e2e-show");
    await studio.until(() => visibleText().includes("Review 1 clip"), "Project page");
    assertPlain("Project (Shows tab)");

    // A clip waits, so the page's button is Review and Find clips is in its menu.
    const more = [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "More")!;
    await act(async () => {
      more.focus();
      more.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    assertPlain("Project (menu)");
    const find = await studio.until(() => [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((b) => b.textContent?.includes("Find clips")), "Find clips in the menu");
    await act(async () => {
      find.click();
    });
    await studio.until(() => document.querySelector("[role=dialog]")?.textContent?.includes("Who is on stage"), "Find clips sheet");
    assertPlain("Find clips sheet (RunForm)");
    await studio.close();

    studio = await openStudio(comedianAnswers, "#/:compositions?project=e2e-show&tab=footage");
    await studio.until(() => visibleText().includes("Choose files"), "Project Footage tab");
    assertPlain("Project (Footage tab)");
    await studio.close();

    studio = await openStudio(comedianAnswers, "#/:compositions?project=e2e-show&tab=exports");
    await studio.until(() => visibleText().includes("e2e-show"), "Project Exports tab");
    assertPlain("Project (Exports tab)");
    await studio.close();

    studio = await openStudio(comedianAnswers, "#/:compositions?project=e2e-show&tab=cuts");
    await studio.until(() => visibleText().includes("To review"), "Project Clips tab");
    assertPlain("Project (Clips tab)");
  });

  it("Library, Exports, Settings, and unknown page notice", async () => {
    studio = await openStudio(comedianAnswers, "#/:library");
    await studio.until(() => visibleText().includes("Library") && visibleText().includes("clip.mp4"), "Library");
    assertPlain("Library");
    await studio.close();

    studio = await openStudio(comedianAnswers, "#/:exports");
    await studio.until(() => visibleText().includes("Exports") && visibleText().includes("No exports yet"), "Exports");
    assertPlain("Exports");
    await studio.close();

    studio = await openStudio(comedianAnswers, "#/");
    await studio.until(() => document.querySelector("header button[title^='Settings']"), "Settings button");
    await act(async () => {
      document.querySelector<HTMLButtonElement>("header button[title^='Settings']")!.click();
    });
    await studio.until(() => document.querySelector("[role=dialog]")?.textContent?.includes("Storage"), "Settings sheet");
    assertPlain("Settings");
    await studio.close();

    studio = await openStudio(comedianAnswers, "#/missing-producer");
    await studio.until(() => visibleText().includes("That page isn't here"), "Unknown page notice");
    assertPlain("Unknown page notice");
  });

  it("Studio at rest (empty-studio hint) and with words picked (Make a clip of this / Delete these words)", async () => {
    studio = await openStudio(comedianAnswers, "#/:compositions/e2e-cut");
    const { host, until } = studio;
    await until(() => host.querySelector("[data-word]"), "Script words");
    expect(visibleText()).toContain("Pick words in the Script, then Make a clip");
    assertPlain("Studio at rest");

    const w0 = host.querySelector<HTMLElement>("[data-word]")!;
    const w3 = host.querySelectorAll<HTMLElement>("[data-word]")[3]!;
    await act(async () => {
      w0.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }));
    });
    await act(async () => {
      w3.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, shiftKey: true }));
    });
    await until(() => host.querySelector("footer")?.textContent?.includes("Make a clip of this"), "Picked words bar");
    expect(host.querySelector("footer")!.textContent).toContain("Delete these words");
    assertPlain("Studio with words picked");
  });
});
