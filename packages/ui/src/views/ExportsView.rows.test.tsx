// @vitest-environment jsdom
import { act } from "react";
import { afterEach, expect, it, vi } from "vitest";
import exported from "@/lib/fixtures/exported-show-api.json";
import { nameOf, openStudio, type Answers, type OpenStudio } from "@/test-studio";

// lib/fixtures/exported-show-api.json is what a real engine answered after it exported the show's one clip, so the rows are drawn from its words.
const EXPORT = exported["/api/exports?limit=500"].exports[0]!;

let page: OpenStudio | null = null;
afterEach(async () => {
  await page?.close();
  page = null;
});

const open = async (change: Answers = {}) => (page = await openStudio({ ...exported, ...change }, "#/:exports"));
const pressable = (root: ParentNode) => [...root.querySelectorAll<HTMLElement>("button,a[href]")];
const named = (root: ParentNode, name: string) => pressable(root).find((el) => nameOf(el) === name);
const press = (el: HTMLElement) => act(async () => el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })));
const rowOf = ({ host, until }: OpenStudio) => until(() => [...host.querySelectorAll<HTMLElement>("tbody tr")].find((tr) => tr.textContent?.includes("opener")), "the clip's row");
const posts = () => vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === "POST").map(([url]) => String(url));

it("a finished clip's row has Save and Open YouTube upload, and no Post (756)", async () => {
  const row = await rowOf(await open());
  const upload = named(row, "Open YouTube upload")!;
  expect(upload.getAttribute("href")).toBe("https://www.youtube.com/upload");
  expect(upload.getAttribute("target")).toBe("_blank");
  expect(named(row, "Save")).toBeTruthy();
  expect(pressable(row).filter((el) => /\bpost\b|connect/i.test(nameOf(el)))).toEqual([]);
});

it("Save shows the clip's file and stays on the list; Open YouTube upload shows it too (756)", async () => {
  const row = await rowOf(await open());
  const reveal = `/exports/${EXPORT.id}/show-in-folder`;
  await press(named(row, "Save")!);
  expect(posts().filter((url) => url.endsWith(reveal))).toHaveLength(1);
  expect(window.location.hash).toBe("#/:exports");
  await page!.until(() => !(named(row, "Save") as HTMLButtonElement).disabled, "Save ready again");
  await press(named(row, "Open YouTube upload")!);
  expect(posts().filter((url) => url.endsWith(reveal))).toHaveLength(2);
});

it("where no file window can open, Save gives the folder's path and a download (756)", async () => {
  const folder = "/srv/HomeStudio/renders/e2e-cut";
  const opened = await open({ [`/api/exports/${EXPORT.id}/show-in-folder`]: { path: folder, opened: false } });
  const row = await rowOf(opened);
  await press(named(row, "Save")!);
  await opened.until(() => row.textContent?.includes(folder), "the folder's path");
  expect(named(row, "Download")!.getAttribute("href")).toBe(EXPORT.file);
});

it("an export still rendering offers neither (756)", async () => {
  const going = { exports: [{ ...EXPORT, id: "job-1", state: "rendering", render: null, file: null }], total: 1 };
  const row = await rowOf(await open({ "/api/exports?limit=500&lineage=true": going }));
  expect(named(row, "Save")).toBeUndefined();
  expect(named(row, "Save to folder")).toBeUndefined();
  expect(named(row, "Open YouTube upload")).toBeUndefined();
});

it("Save to folder on one finished export posts its id and confirms where it landed (816)", async () => {
  const dest = "/Users/dan/iCloud/TikTok";
  const opened = await open({
    "/api/exports/save-to-folder": { folder: dest, saved: [{ id: EXPORT.id, video: "opener.mp4", caption: "opener.txt", replaced: false }] },
  });
  const row = await rowOf(opened);
  await press(named(row, "Save to folder")!);
  await opened.until(() => row.textContent?.includes(`Saved to ${dest}`), "the saved confirmation");
  const call = vi.mocked(fetch).mock.calls.find(([url, init]) => String(url).endsWith("/api/exports/save-to-folder") && init?.method === "POST");
  expect(call).toBeTruthy();
  expect(JSON.parse(String(call![1]?.body))).toEqual({ ids: [EXPORT.id] });
});

it("Save to folder on several ticked exports posts their ids in the order shown (816)", async () => {
  const dest = "/Users/dan/iCloud/TikTok";
  const second = { ...EXPORT, id: "e2e-cut/9x16/20261225-100500-second", render: "20261225-100500-second", name: "closer", cut: "c2", file: "/api/renders/e2e-cut/9x16/20261225-100500-second/render.mp4" };
  const opened = await open({
    "/api/exports?limit=500&lineage=true": { exports: [EXPORT, second], total: 2 },
    "/api/exports/save-to-folder": {
      folder: dest,
      saved: [
        { id: EXPORT.id, video: "01 - opener.mp4", caption: "01 - opener.txt", replaced: false },
        { id: second.id, video: "02 - closer.mp4", caption: "02 - closer.txt", replaced: false },
      ],
    },
  });
  await rowOf(opened);
  const tickAll = opened.host.querySelector<HTMLInputElement>('input[aria-label="Tick every finished export in this list"]')!;
  await act(async () => {
    tickAll.click();
  });
  const saveMany = await opened.until(() => named(opened.host, "Save to folder (2)"), "Save to folder (2) button");
  await press(saveMany);
  await opened.until(() => opened.host.textContent?.includes(`Saved 2 exports to ${dest}`), "batch saved confirmation");
  const call = vi.mocked(fetch).mock.calls.find(([url, init]) => String(url).endsWith("/api/exports/save-to-folder") && init?.method === "POST");
  expect(call).toBeTruthy();
  expect(JSON.parse(String(call![1]?.body))).toEqual({ ids: [EXPORT.id, second.id] });
});

it("Save to folder numbers several in the order the grouped list shows them, not the order they came (816)", async () => {
  const other = { ...EXPORT, id: "other/9x16/20261224-100000", composition: "other", title: "Other", render: "20261224-100000", startedAt: "2026-12-24T10:00:00.000Z" };
  const older = { ...EXPORT, id: "e2e-cut/9x16/20261223-100000", render: "20261223-100000", startedAt: "2026-12-23T10:00:00.000Z" };
  const opened = await open({
    "/api/exports?limit=500&lineage=true": { exports: [EXPORT, other, older], total: 3 },
    "/api/exports/save-to-folder": { folder: "/tmp/post", saved: [] },
  });
  await rowOf(opened);
  // The other composition was rendered last, so its group is listed first; a closed group's rows can be ticked all the same.
  for (const all of opened.host.querySelectorAll<HTMLInputElement>('input[aria-label="Tick every finished export in this list"]')) {
    await act(async () => {
      all.click();
    });
  }
  await press(await opened.until(() => named(opened.host, "Save to folder (3)"), "Save to folder (3) button"));
  const call = await opened.until(() => vi.mocked(fetch).mock.calls.find(([url]) => String(url).endsWith("/api/exports/save-to-folder")), "the save call");
  expect(JSON.parse(String(call[1]?.body))).toEqual({ ids: [other.id, EXPORT.id, older.id] });
});

it("a failed export shows one plain line, raw text behind Details, and one Try again (W5)", async () => {
  const raw = "hyperframes render ended with 1: Error: Chrome cannot start. Set HYPERFRAMES_BROWSER_PATH to a Chrome or Chromium executable.";
  const failed = { ...EXPORT, id: "job-fail-1", state: "failed", render: null, file: null, job: "job-fail-1", error: raw };
  page = await openStudio(
    {
      ...exported,
      "/api/exports?limit=500&lineage=true": { exports: [failed], total: 1 },
      "/api/exports/job-fail-1": failed,
    },
    "#/:exports/job-fail-1",
  );
  const article = await page.until(() => page!.host.querySelector<HTMLElement>("article"), "the failed export detail");
  await page.until(() => article.textContent?.includes("Chrome couldn't start in time"), "the plain error line");
  expect(article.textContent).toContain("Chrome couldn't start in time — the computer may be busy. Close a few apps and try again.");
  const details = article.querySelector("details pre");
  expect(details?.textContent).toBe(raw);
  const tryAgainButtons = pressable(article).filter((el) => nameOf(el) === "Try again");
  expect(tryAgainButtons).toHaveLength(1);
});
