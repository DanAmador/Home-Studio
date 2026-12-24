// @vitest-environment jsdom
import { act } from "react";
import { afterEach, expect, it } from "vitest";
import exported from "@/lib/fixtures/exported-show-api.json";
import { nameOf, openStudio, type OpenStudio } from "@/test-studio";

// Real answers of an engine that exported the show's one clip (lib/fixtures/exported-show-api.json).
const EXPORT = exported["/api/exports?limit=500"].exports[0]!;

let page: OpenStudio | null = null;
afterEach(async () => {
  await page?.close();
  page = null;
});

const linkNamed = (root: ParentNode, name: string) => [...root.querySelectorAll<HTMLAnchorElement>("a[href]")].find((a) => nameOf(a) === name);

it("Upload 1 clip opens the export's row, with Save and Open YouTube upload on it (756)", async () => {
  // The same clip exported before too: still one clip, and the newest one's row opens.
  const older = { ...EXPORT, id: `${EXPORT.composition}/${EXPORT.format}/older`, render: "older", startedAt: "2026-12-01T10:00:00.000Z" };
  page = await openStudio({ ...exported, "/api/exports?limit=500": { exports: [EXPORT, older], total: 2 } }, "#/:compositions?project=e2e-show");
  const { host, until } = page;
  const next = await until(() => linkNamed(host, "Upload 1 clip"), "Upload 1 clip");
  await act(async () => {
    window.location.hash = next.getAttribute("href")!;
  });
  const row = await until(() => host.querySelector<HTMLElement>("li:has([aria-current=true])"), "the export's row, lit");
  expect([...row.querySelectorAll("a")].find((a) => nameOf(a).startsWith("opener"))!.getAttribute("href")).toBe(`#/:exports/${EXPORT.id}`);
  expect([...row.querySelectorAll("button")].map(nameOf)).toContain("Save");
  expect(linkNamed(row, "Open YouTube upload")!.href).toBe("https://www.youtube.com/upload");
  expect(host.querySelectorAll("li [aria-current=true]")).toHaveLength(1);
  expect(host.textContent).not.toMatch(/Post \d/);
});

it("a comedian's workflow list leaves out the one that needs Google keys (756)", async () => {
  page = await openStudio(exported, "#/:workflows");
  const { host, until } = page;
  await until(() => host.querySelector("nav[aria-label=Workflows] a[href='#/:workflows/find-moments']"), "Find clips in the list");
  expect(host.querySelector("a[href='#/:workflows/publish-approved-cuts']")).toBeNull();
});
