// @vitest-environment jsdom
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorkflowRun } from "@homestudio/contract/api";
import exported from "@/lib/fixtures/exported-show-api.json";
import engineNodes from "./fixtures/engine-workflow-nodes.json";
import forms from "./fixtures/engine-run-forms.json";
import { nameOf, openStudio, type OpenStudio } from "@/test-studio";

let page: OpenStudio | null = null;
afterEach(async () => {
  await page?.close();
  page = null;
});

const buttonNamed = (root: ParentNode, match: RegExp) =>
  [...root.querySelectorAll<HTMLButtonElement>("button")].find((b) => match.test(nameOf(b)));

const projectWithWorkflow = (id: string, preset?: string) => ({
  "/api/projects-list": {
    projects: exported["/api/projects-list"].projects.map((p) =>
      p.name === "e2e-show" ? { ...p, workflow: { id, ...(preset ? { preset } : {}) } } : p,
    ),
  },
});

// The recorded show with its footage and no clip or export yet: finding clips is the next step, so it is the page's button.
const NONE = { exports: [], total: 0 };
const base = {
  ...exported,
  ...engineNodes,
  "/api/workflows": [...engineNodes["/api/workflows"], forms.prep],
  "/api/compositions/e2e-cut/cuts": { ...exported["/api/compositions/e2e-cut/cuts"], ranges: [] },
  "/api/exports?limit=500": NONE,
  "/api/exports?limit=500&lineage=true": NONE,
  "/api/exports?state=done&limit=500": NONE,
  "/api/workflow-runs?project=e2e-show": [],
};
const PAGE = "#/:compositions?project=e2e-show";
const INSTALL = "install Claude Code, Codex or Antigravity";

// `forms` is a real engine's answers for three machines: no agent, only Antigravity, Claude Code signed out. The engine's
// workflows-agent-ready.test.ts records them, and fails when the engine would answer otherwise.
describe("ProjectView AI agent readiness (755)", () => {
  const cases = [
    { name: "no AI agent is installed", on: forms.none, workflow: ["find-moments", "stand-up"], button: "Find clips", reason: `Find clips needs an AI agent: ${INSTALL}` },
    { name: "only Antigravity is installed and nobody picked it", on: forms.antigravity, workflow: ["find-moments", "stand-up"], button: "Find clips", reason: "Find clips needs an AI agent: pick Antigravity in Settings" },
    { name: "a workflow it holds asks an agent", on: forms.none, workflow: ["find-moments-in-a-gig", "stand-up"], button: "Find moments in a gig", reason: `Find moments in a gig needs an AI agent: ${INSTALL}` },
    { name: "its prep recipe asks an agent", on: forms.none, workflow: ["prep-a-recording", "standup-set"], button: "Prep a recording", reason: `Prep a recording needs an AI agent: ${INSTALL}` },
  ] as const;
  it.each(cases)("disables Run with the engine's reason when $name", async ({ on, workflow: [id, preset], button, reason }) => {
    page = await openStudio({ ...base, ...projectWithWorkflow(id, preset), ...on }, PAGE);
    const { host, until } = page;
    const status = await until(() => [...host.querySelectorAll<HTMLElement>("[role=status]")].find((s) => !s.textContent.startsWith("Still loading")), "the reason");
    expect(status.textContent).toBe(reason);
    const run = await until(() => buttonNamed(host, new RegExp(`^${button}$`)), button);
    expect(run.disabled).toBe(true);
    expect(run.title).toBe(reason);
    expect(buttonNamed(host, /^Sign in/)).toBeUndefined();
  });

  it("offers Sign in beside the disabled Run when Claude Code is signed out", async () => {
    page = await openStudio({ ...base, ...forms.signedOut, "/api/agents/signin": { message: "Opened Claude Code sign-in." } }, PAGE);
    const { host, until } = page;
    const signIn = await until(() => buttonNamed(host, /^Sign in to Claude Code$/), "Sign in");
    expect(host.querySelector("[role=status]")!.textContent).toBe("Claude Code is not signed in. Sign in to it in Settings.");
    expect(buttonNamed(host, /^Find clips$/)!.disabled).toBe(true);
    await act(async () => signIn.click());
    await until(() => host.textContent!.includes("Opened Claude Code sign-in."), "what to do next");
    const sent = vi.mocked(fetch).mock.calls.find(([url]) => String(url).endsWith("agents/signin"))!;
    expect(JSON.parse(String(sent[1]!.body))).toEqual({ id: "claude" });
  });

  it.each([
    ["check-a-clip", undefined, /^Check a clip$/],
    ["prep-a-recording", "just-the-words", /^Prep a recording$/],
  ] as const)("leaves Run on for %s %s with no AI agent, which it never asks", async (id, preset, button) => {
    page = await openStudio({ ...base, ...projectWithWorkflow(id, preset), ...forms.none }, PAGE);
    const { host, until } = page;
    const run = await until(() => buttonNamed(host, button), "Run");
    await until(() => vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes(`${id}/form`)), "the form to be asked for");
    await act(async () => new Promise((done) => setTimeout(done, 50)));
    expect(run.disabled).toBe(false);
    expect(host.querySelector("[role=status]")).toBeNull();
  });

  it("says it on the run sheet for the preset picked there", async () => {
    const quick = { "/api/workflow-runs?project=e2e-show&workflow=prep-a-recording": [] };
    page = await openStudio({ ...base, ...projectWithWorkflow("prep-a-recording", "just-the-words"), ...forms.none, ...quick }, PAGE);
    const { host, until } = page;
    const open = await until(() => buttonNamed(host, /^Prep a recording$/), "Run");
    await act(async () => open.click());
    const dialog = await until(() => document.querySelector<HTMLElement>("[role=dialog]"), "the run sheet");
    const run = await until(() => buttonNamed(dialog, /^Run$/), "the sheet's Run");
    expect(run.disabled).toBe(false);
    const picker = await until(() => dialog.querySelector<HTMLElement>("[role=combobox]"), "the preset picker");
    await act(async () => {
      picker.focus();
      picker.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    const option = await until(() => [...document.querySelectorAll<HTMLElement>("[role=option]")].find((o) => /Stand-up set/.test(o.textContent!)), "Stand-up set");
    await act(async () => {
      option.focus();
      option.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    const reason = await until(() => dialog.querySelector<HTMLElement>("[role=status]"), "the reason");
    expect(reason.textContent).toBe(`Prep a recording needs an AI agent: ${INSTALL}`);
    expect(buttonNamed(dialog, /^Run$/)!.disabled).toBe(true);
  });

  it("shows a failed run's reason in one sentence at the top of the run page", async () => {
    const failedRun: WorkflowRun = {
      id: "run-failed-755",
      workflow: "find-moments",
      workflowHash: "abc123",
      preset: "stand-up",
      nodes: [
        { id: "prep", node: "prep" },
        { id: "pick", node: "pick-units", from: { tracks: "prep.tracks", segments: "prep.bits" } },
      ],
      input: { recording: { kind: "recording", id: "gig/clip.mp4" } },
      overrides: {},
      claude: { cap: 40, used: 1 },
      state: "failed",
      startedAt: "2026-12-22T09:00:00.000Z",
      endedAt: "2026-12-22T09:00:12.000Z",
      items: [
        {
          id: "prep@root",
          node: "prep",
          key: "root",
          parent: null,
          state: "done",
          inputs: { recording: { kind: "recording", id: "gig/clip.mp4" } },
          outputs: {},
          startedAt: "2026-12-22T09:00:00.000Z",
          endedAt: "2026-12-22T09:00:05.000Z",
        },
        {
          id: "pick@root",
          node: "pick",
          key: "root",
          parent: null,
          state: "failed",
          inputs: {},
          error: "Claude's turn failed: Not logged in · Please run /login",
          startedAt: "2026-12-22T09:00:05.000Z",
          endedAt: "2026-12-22T09:00:12.000Z",
        },
      ],
    };
    page = await openStudio(
      {
        ...base,
        "/api/workflow-runs/run-failed-755": failedRun,
      },
      "#/:runs/run-failed-755",
    );
    const { host, until } = page;
    const alert = await until(() => host.querySelector<HTMLElement>("header [role=alert]"), "failure banner in run header");
    expect(alert.textContent).toContain("Claude couldn't answer: its login has run out.");
  });
});
