// @vitest-environment jsdom
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorkflowRun } from "@homestudio/contract/api";
import exported from "@/lib/fixtures/exported-show-api.json";
import engineNodes from "@/views/fixtures/engine-workflow-nodes.json";
import forms from "@/views/fixtures/engine-run-forms.json";
import { nameOf, openStudio, type OpenStudio } from "@/test-studio";

let page: OpenStudio | null = null;
afterEach(async () => {
  await page?.close();
  page = null;
});

const FORM = "/api/workflows/find-moments/form?preset=stand-up";
const RUNS = "/api/workflow-runs?project=e2e-show&workflow=find-moments";
// The form is a real engine's answer (workflows-agent-ready.test.ts records it); with an agent ready it carries no reason.
const { agent: _reason, ...ready } = forms.none[FORM];
// No clip or export yet: finding clips is the next step, so it is the page's button.
const NONE = { exports: [], total: 0 };
const base = {
  ...exported,
  ...engineNodes,
  "/api/compositions/e2e-cut/cuts": { ...exported["/api/compositions/e2e-cut/cuts"], ranges: [] },
  "/api/exports?limit=500": NONE,
  "/api/exports?limit=500&lineage=true": NONE,
  "/api/exports?state=done&limit=500": NONE,
  "/api/workflow-runs?project=e2e-show": [],
  "/api/projects-list": { projects: exported["/api/projects-list"].projects.map((p) => (p.name === "e2e-show" ? { ...p, workflow: { id: "find-moments", preset: "stand-up" } } : p)) },
  [FORM]: ready,
  [RUNS]: [],
};

const buttonNamed = (root: ParentNode, match: RegExp) => [...root.querySelectorAll<HTMLButtonElement>("button")].find((b) => match.test(nameOf(b)));
const fieldLabelled = (root: ParentNode, label: string) => {
  const found = [...root.querySelectorAll("label")].find((l) => l.textContent === label);
  return found ? root.querySelector<HTMLInputElement>(`[id="${found.htmlFor}"]`) : null;
};

async function openFindClips(change: Record<string, unknown> = {}) {
  page = await openStudio({ ...base, ...change }, "#/:compositions?project=e2e-show");
  const { host, until } = page;
  const open = await until(() => buttonNamed(host, /^Find clips$/), "Find clips");
  await act(async () => open.click());
  const dialog = await until(() => document.querySelector<HTMLElement>("[role=dialog]"), "the window");
  await until(() => fieldLabelled(dialog, "Who is on stage"), "the questions");
  return { dialog, until };
}

describe("Find clips from a project (788)", () => {
  it("asks only its questions: no diagram, and who is on stage marked as needed before Run is pressed", async () => {
    const { dialog } = await openFindClips();
    expect(dialog.querySelector(".react-flow")).toBeNull();
    expect(dialog.textContent).not.toMatch(/feeds|Loading the steps/);
    for (const label of ["Style", "Which recordings", "Who is on stage"]) expect(fieldLabelled(dialog, label), label).not.toBeNull();
    const cast = fieldLabelled(dialog, "Who is on stage")!;
    expect(cast.required).toBe(true);
    const hint = document.getElementById(cast.getAttribute("aria-describedby")!.split(" ")[0]!)!;
    expect(hint.textContent).toContain("Needed");
    // The optional question waits behind More.
    expect(fieldLabelled(dialog, "Show to cut from (optional)")).toBeNull();
    await act(async () => buttonNamed(dialog, /^More$/)!.click());
    expect(fieldLabelled(dialog, "Show to cut from (optional)")).not.toBeNull();
  });

  it("fills who is on stage from the project's newest run", async () => {
    const run = (id: string, startedAt: string, cast: string): WorkflowRun => ({
      id,
      workflow: "find-moments",
      workflowHash: "abc123",
      preset: "stand-up",
      nodes: [],
      input: { recording: { kind: "recording", id: "gig/clip.mp4" }, cast: { kind: "text", id: cast } },
      overrides: {},
      claude: { cap: 40, used: 0 },
      state: "done",
      startedAt,
      items: [],
    });
    const older = run("older", "2026-12-20T09:00:00.000Z", "Ana");
    const newer = run("newer", "2026-12-22T09:00:00.000Z", "Ana, Ben");
    const { dialog, until } = await openFindClips({
      [RUNS]: [older, newer].map(({ id, startedAt, state, preset }) => ({ id, startedAt, state, preset, workflow: "find-moments" })),
      "/api/workflow-runs/older": older,
      "/api/workflow-runs/newer": newer,
    });
    await until(() => fieldLabelled(dialog, "Who is on stage")!.value === "Ana, Ben", "the last cast");
    expect(dialog.textContent).not.toContain("Needed");
  });

  it("lists the agents found on this machine when none is chosen, and sends the pick", async () => {
    const { dialog, until } = await openFindClips(forms.antigravity);
    const use = await until(() => buttonNamed(dialog, /^Use Antigravity$/), "the agent");
    await act(async () => use.click());
    await until(() => vi.mocked(fetch).mock.calls.some(([url, init]) => String(url).endsWith("/api/agents") && init?.method === "POST"), "the pick");
    const sent = vi.mocked(fetch).mock.calls.find(([url, init]) => String(url).endsWith("/api/agents") && init?.method === "POST")!;
    expect(JSON.parse(String(sent[1]!.body))).toEqual({ id: "agy" });
  });
});
