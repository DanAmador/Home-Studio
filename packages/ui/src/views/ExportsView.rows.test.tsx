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
  expect(named(row, "Open YouTube upload")).toBeUndefined();
});
