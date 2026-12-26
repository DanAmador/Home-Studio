// @vitest-environment jsdom
// Workflows and Runs on the whole app: which draft "Done changing" lets go, and what a run parked for something else than a cut says.
import { act } from "react";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { Workflow, WorkflowRunListing } from "@homestudio/contract/api";
import { openStudio, type OpenStudio } from "@/test-studio";
import waitingRuns from "./fixtures/engine-waiting-runs.json";

let page: OpenStudio | null = null;
beforeEach(() => sessionStorage.clear());
afterEach(async () => {
  await page?.close();
  page = null;
});

const button = (name: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === name);
const inner: Workflow = { id: "inner", name: "Inner", nodes: [{ id: "cut", node: "mark-cuts" }] };
const outer: Workflow = { id: "outer", name: "Outer", nodes: [{ id: "held", node: "workflow", params: { workflow: "inner" } }] };
const KEY = (id: string) => `homestudio.workflow-draft.${id}`;
const keepDraft = (w: Workflow) => sessionStorage.setItem(KEY(w.id), JSON.stringify({ ...w, name: `${w.name} changed` }));

/** Opens a workflow's steps, presses Done changing and says yes to leaving the changes. */
async function doneChanging(hash: string) {
  page = await openStudio({ "/api/workflows": [outer, inner] }, hash);
  const { until } = page;
  await until(() => document.body.textContent?.includes("unsaved changes"), "the draft");
  await act(async () => button("← Done changing")!.click());
  const leave = await until(() => button("Leave"), "the question");
  await act(async () => leave.click());
  await until(() => !window.location.hash.includes("inside") && !button("Leave"), "the outer workflow");
  return page;
}

it("Done changing inside a held workflow lets go of that one's draft and keeps the outer one's", async () => {
  keepDraft(outer);
  keepDraft(inner);
  const { until } = await doneChanging("#/:workflows/outer?inside=held");
  expect(sessionStorage.getItem(KEY("inner"))).toBeNull();
  expect(JSON.parse(sessionStorage.getItem(KEY("outer"))!)).toMatchObject({ name: "Outer changed" });
  // The outer one's changes still wait, so its steps are what opens.
  await until(() => document.querySelector("h1")?.textContent === "Outer changed", "the outer draft");
});

it("Done changing on the workflow itself lets go of its draft and opens its overview", async () => {
  keepDraft(outer);
  keepDraft(inner);
  const { until } = await doneChanging("#/:workflows/outer?steps=1");
  await until(() => button("Change steps"), "the overview");
  expect(sessionStorage.getItem(KEY("outer"))).toBeNull();
  expect(sessionStorage.getItem(KEY("inner"))).not.toBeNull();
});

it("Runs says what each waiting run waits for, and calls only a cut's review one", async () => {
  page = await openStudio({ "/api/workflow-runs": waitingRuns as WorkflowRunListing[], "/api/workflows": [outer, inner] }, "#/:runs");
  const { host, until } = page;
  const group = await until(() => host.querySelector("section[aria-label='Needs you']"), "Needs you");
  const rows = [...group.querySelectorAll("[data-testid=run]")].map((r) => r.textContent ?? "");
  expect(rows).toHaveLength(4);
  const [cuts, edits, sync, held] = rows;
  expect(cuts).toContain("1 cut waits for your review, 1 step waits for you");
  expect(cuts).toContain("Review clips");
  expect(edits).toContain("2 edits wait for your review");
  for (const row of [sync, held]) {
    expect(row).toContain("1 step waits for you");
    expect(row).toContain("See what waits");
    expect(row).not.toMatch(/cut waits|Review/);
  }
});
