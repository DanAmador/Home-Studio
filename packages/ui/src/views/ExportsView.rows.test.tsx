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
const rowOf = ({ host, until }: OpenStudio) => until(() => [...host.querySelectorAll<HTMLElement>("li[data-row]")].find((li) => li.textContent?.includes("opener")), "the clip's row");
/** The finished export opened beside the list, where its own buttons are. */
const openedOf = async (change: Answers = {}) => {
  const studio = await openStudio({ ...exported, ...change }, `#/:exports/${EXPORT.id}`);
  page = studio;
  const article = await studio.until(() => studio.host.querySelector<HTMLElement>("article"), "the opened export");
  return { studio, article };
};
const select = async ({ host, until }: OpenStudio) => press(await until(() => named(host, "Select"), "Select"));
const tickAll = (host: HTMLElement) => act(async () => host.querySelector<HTMLInputElement>('input[aria-label="Tick every finished export in this list"]')!.click());
const posts = () => vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === "POST").map(([url]) => String(url));

it("a finished video is one row with its picture, name, length and shape; it opens to Save and Open YouTube upload (756)", async () => {
  const row = await rowOf(await open());
  expect(row.querySelector("img")!.getAttribute("src")).toBe(EXPORT.file!.replace("render.mp4", "thumb.jpg"));
  expect(row.textContent).toContain("opener");
  expect(row.textContent).toContain("E2E cut · 16:9");
  expect(row.textContent).toContain("0:02");
  expect(pressable(row).map((el) => el.getAttribute("href"))).toEqual([`#/:exports/${EXPORT.id}`]);
  await page!.close();
  const { article } = await openedOf();
  expect(article.querySelector("video")!.getAttribute("src")).toBe(EXPORT.file);
  const upload = named(article, "Open YouTube upload")!;
  expect(upload.getAttribute("href")).toBe("https://www.youtube.com/upload");
  expect(upload.getAttribute("target")).toBe("_blank");
  expect(named(article, "Save")).toBeTruthy();
  expect(named(article, "Save to folder")).toBeTruthy();
  expect(pressable(article).filter((el) => /\bpost\b|connect/i.test(nameOf(el)))).toEqual([]);
});

it("Save shows the clip's file and stays on it; Open YouTube upload shows it too (756)", async () => {
  const { studio, article } = await openedOf();
  const reveal = `/exports/${EXPORT.id}/show-in-folder`;
  await press(named(article, "Save")!);
  expect(posts().filter((url) => url.endsWith(reveal))).toHaveLength(1);
  expect(window.location.hash).toBe(`#/:exports/${EXPORT.id}`);
  await studio.until(() => !(named(article, "Save") as HTMLButtonElement).disabled, "Save ready again");
  await press(named(article, "Open YouTube upload")!);
  expect(posts().filter((url) => url.endsWith(reveal))).toHaveLength(2);
});

it("where no file window can open, Save gives the folder's path and a download (756)", async () => {
  const folder = "/srv/HomeStudio/renders/e2e-cut";
  const { studio, article } = await openedOf({ [`/api/exports/${EXPORT.id}/show-in-folder`]: { path: folder, opened: false } });
  await press(named(article, "Save")!);
  await studio.until(() => article.textContent?.includes(folder), "the folder's path");
  expect(named(article, "Download")!.getAttribute("href")).toBe(EXPORT.file);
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
  const { studio, article } = await openedOf({
    "/api/exports/save-to-folder": { folder: dest, saved: [{ id: EXPORT.id, video: "opener.mp4", caption: "opener.txt", replaced: false }] },
  });
  await press(named(article, "Save to folder")!);
  await studio.until(() => article.textContent?.includes(`Saved to ${dest}`), "the saved confirmation");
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
  await select(opened);
  await tickAll(opened.host);
  const saveMany = await opened.until(() => named(opened.host, "Save to folder (2)"), "Save to folder (2) button");
  await press(saveMany);
  await opened.until(() => opened.host.textContent?.includes(`Saved 2 exports to ${dest}`), "batch saved confirmation");
  const call = vi.mocked(fetch).mock.calls.find(([url, init]) => String(url).endsWith("/api/exports/save-to-folder") && init?.method === "POST");
  expect(call).toBeTruthy();
  expect(JSON.parse(String(call![1]?.body))).toEqual({ ids: [EXPORT.id, second.id] });
});

it("Save to folder numbers several in the order the list shows them, by project, not the order they came (816)", async () => {
  const other = { ...EXPORT, id: "other/9x16/20261224-100000", composition: "other", title: "Other", render: "20261224-100000", startedAt: "2026-12-21T10:00:00.000Z" };
  const older = { ...EXPORT, id: "e2e-cut/16x9/20261223-100000", render: "20261223-100000", label: "first-try", cut: "c0", startedAt: "2026-12-20T10:00:00.000Z" };
  const opened = await open({
    "/api/exports?limit=500&lineage=true": { exports: [EXPORT, older, other], total: 3 },
    "/api/exports/save-to-folder": { folder: "/tmp/post", saved: [] },
  });
  await rowOf(opened);
  await select(opened);
  await tickAll(opened.host);
  await press(await opened.until(() => named(opened.host, "Save to folder (3)"), "Save to folder (3) button"));
  const call = await opened.until(() => vi.mocked(fetch).mock.calls.find(([url]) => String(url).endsWith("/api/exports/save-to-folder")), "the save call");
  // The other video is newer than the first try, but the newest one's project is listed whole, first.
  expect(JSON.parse(String(call[1]?.body))).toEqual({ ids: [EXPORT.id, older.id, other.id] });
});

it("300 exports are one row a video, thirty at first, in at most 150 controls", async () => {
  // 150 videos exported twice each, from the row a real engine answered with.
  const many = Array.from({ length: 300 }, (_, i) => {
    const video = i % 150;
    const at = new Date(Date.UTC(2026, 11, 22) - i * 60_000).toISOString();
    return { ...EXPORT, id: `e2e-cut/16x9/r${i}`, render: `r${i}`, label: `clip-${video}`, cut: `c${video}`, startedAt: at, enqueuedAt: at, file: `/api/renders/e2e-cut/16x9/r${i}/render.mp4` };
  });
  const opened = await open({ "/api/exports?limit=500&lineage=true": { exports: many, total: 300 } });
  const rows = () => opened.host.querySelectorAll("li[data-row]").length;
  await opened.until(() => rows() === 30 && opened.host.textContent?.includes("150 videos exported"), "thirty rows");
  const controls = opened.host.querySelectorAll("button,a[href],input,select,textarea,summary,[tabindex]:not([tabindex='-1'])");
  expect(controls.length).toBeLessThanOrEqual(150);
  await press(named(opened.host, "Show older (120)")!);
  expect(rows()).toBe(60);
});

it("running and failed ones are on top, and an earlier export of a video waits inside it", async () => {
  const earlier = { ...EXPORT, id: "e2e-cut/16x9/earlier", render: "earlier", startedAt: "2026-12-01T10:00:00.000Z" };
  const going = { ...EXPORT, id: "job-2", cut: "c9", label: "teaser", state: "rendering", render: null, file: null, job: "job-2", progress: { percent: 40, phase: "Capturing" } };
  const failed = { ...EXPORT, id: "job-3", cut: "c8", label: "closer", state: "failed", render: null, file: null, job: "job-3", error: "boom" };
  const opened = await open({ "/api/exports?limit=500&lineage=true": { exports: [going, failed, EXPORT, earlier], total: 4 } });
  await rowOf(opened);
  const rows = [...opened.host.querySelectorAll<HTMLElement>("li[data-row]")];
  expect(rows).toHaveLength(3);
  expect(rows[0]!.textContent).toContain("Exporting 40%");
  expect(named(rows[0]!, "Cancel")).toBeTruthy();
  expect(named(rows[1]!, "Try again")).toBeTruthy();
  expect(rows[2]!.textContent).toContain("2 exports");
  await page!.close();
  const { article } = await openedOf({ "/api/exports?limit=500&lineage=true": { exports: [EXPORT, earlier], total: 2 } });
  await page!.until(() => article.textContent?.includes("Other exports of this video (1)"), "the earlier export");
  expect(article.querySelector(`a[href="#/:exports/${earlier.id}"]`)).toBeTruthy();
});

it("with none, it says so and has a way on", async () => {
  const opened = await open({ "/api/exports?limit=500&lineage=true": { exports: [], total: 0 } });
  await opened.until(() => opened.host.textContent?.includes("No exports yet"), "the empty notice");
  expect(named(opened.host, "Go to projects")!.getAttribute("href")).toBe("#/:projects");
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
