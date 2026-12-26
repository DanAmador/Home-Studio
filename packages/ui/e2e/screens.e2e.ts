// The screens opened as a person opens them, on a throwaway store (global-setup.ts starts it): the six main pages, then
// the four paths everything else hangs on: open a project, edit, export, review cuts. Each step fails on the page's own
// "This page didn't load", on anything thrown in the page, or when what it must show never shows.
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import type { Browser, Page } from "playwright-core";
import type { StorageView } from "@homestudio/contract/api";
import { SEED } from "./studio";
import { expectScreen, launch, newScreen, openScreen } from "./screen";

const { url } = inject("studio");
let browser: Browser;

beforeAll(async () => {
  browser = await launch();
});
afterAll(async () => {
  await browser?.close();
});

async function api<T>(route: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${url}/api/${route}`, init);
  if (!res.ok) throw new Error(`/api/${route}: ${res.status} ${await res.text()}`);
  return (await res.json()) as T;
}

/** The Script tab, open: pressed when it is already, it would fold away. */
async function openScript(page: Page): Promise<void> {
  const tab = page.getByRole("tab", { name: "Script", exact: true });
  await tab.waitFor();
  if ((await tab.getAttribute("aria-selected")) !== "true") await tab.click();
}

/** Waits until `test` holds of what the engine says, so a path is judged by what it did to the store, not by the screen alone. */
async function eventually<T>(read: () => Promise<T>, test: (value: T) => boolean, what: string, ms = 20_000): Promise<T> {
  const end = Date.now() + ms;
  let last: T | undefined;
  while (Date.now() < end) {
    last = await read();
    if (test(last)) return last;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`${what} never happened; the engine last said ${JSON.stringify(last).slice(0, 500)}`);
}

describe("adding footage to a project", () => {
  it("adds a folder to the open project without making another project", async () => {
    const { root } = inject("studio");
    const folder = path.join(root, "project-videos");
    mkdirSync(folder, { recursive: true });
    copyFileSync(path.join(root, SEED.file), path.join(folder, "show.mp4"));
    await api("projects", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "My show" }) });
    const before = await api<{ projects: { name: string }[] }>("projects-list");
    const screen = await newScreen(browser);
    await openScreen(screen, url, "#/:compositions?project=My+show&tab=footage", "Choose files");
    await screen.page.getByRole("button", { name: "Add a whole folder" }).click();
    await screen.page.getByLabel("Folder path").fill(folder);
    await screen.page.getByRole("button", { name: "Go", exact: true }).click();
    await screen.page.getByText("show.mp4", { exact: true }).waitFor();
    await expectScreen(screen, "0:06");
    if (process.env.HOMESTUDIO_TICKET_754_SHOT) await screen.page.screenshot({ path: process.env.HOMESTUDIO_TICKET_754_SHOT });
    await screen.page.getByRole("button", { name: "Choose this folder" }).click();
    await eventually(() => api<{ folders: { name: string; project: string | null }[] }>("library"), (v) => v.folders.some((f) => f.name === "project-videos" && f.project === "My show"), "folder bound to project");
    const after = await api<{ projects: { name: string }[] }>("projects-list");
    expect(after.projects.map((p) => p.name).sort()).toEqual(before.projects.map((p) => p.name).sort());
  });
});

describe("the six main pages open", () => {
  it("Projects: the seeded project is on it", async () => {
    await openScreen(await newScreen(browser), url, "#/", SEED.project, "projects");
  });

  it("Library: the seeded recording is on it", async () => {
    await openScreen(await newScreen(browser), url, "#/:library", SEED.file, "library");
  });

  it("Library → Add a folder → Browse: the app's own picker starts at Home, on every system (640)", async () => {
    const screen = await newScreen(browser);
    await openScreen(screen, url, "#/:library", SEED.file);
    await screen.page.getByRole("button", { name: "Add footage" }).click();
    await screen.page.getByRole("button", { name: "Browse" }).click();
    const picker = screen.page.getByRole("group", { name: "Folders" });
    await picker.getByRole("button", { name: "Home", exact: true }).waitFor();
    await expectScreen(screen, "Where footage usually is", "folder-picker");
    // Going into Home shows its path, and Choose fills the field with it: no path typed, on Windows as on a Mac.
    await picker.getByRole("button", { name: "Home", exact: true }).click();
    await picker.getByRole("button", { name: "↑ Up" }).waitFor();
    await picker.getByRole("button", { name: "Choose this folder" }).click();
    expect(await screen.page.getByLabel("Path of a folder on this computer").inputValue()).not.toBe("");
    await expectScreen(screen, "Add a folder from disk", "folder-chosen");
  });

  it("Compositions: the seeded composition is on it", async () => {
    await openScreen(await newScreen(browser), url, "#/:compositions", SEED.title);
  });

  it("Workflows: the built-in workflows are on it", async () => {
    await openScreen(await newScreen(browser), url, "#/:workflows", "Prep a recording");
  });

  it("Exports: its counts are on it", async () => {
    await openScreen(await newScreen(browser), url, "#/:exports", /No exports yet|videos? exported/);
  });

  it("exports rows fit at 1024 px with long video names", async () => {
    const screen = await newScreen(browser);
    const { page } = screen;
    await page.setViewportSize({ width: 1024, height: 768 });
    const recorded = (await import("../src/lib/fixtures/exported-show-api.json")).default["/api/exports?limit=500"];
    const title = "A very long video title ".repeat(20);
    const video = { ...recorded.exports[0]!, title, name: title, cut: null, label: null, range: null };
    await page.route(/\/api\/exports\?/, (route) => route.fulfill({ json: { exports: [video], total: 1 } }));
    await openScreen(screen, url, "#/:exports", /A very long video title/);
    const row = page.locator("li[data-row]").first();
    expect(await row.evaluate((el) => el.getBoundingClientRect().right <= window.innerWidth && getComputedStyle(el).flexWrap === "wrap")).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    expect(await row.locator(".truncate").first().evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
    await expectScreen(screen, /A very long video title/, "exports-1024");
  });

  it("assistant guide explains comment passes with Codex chosen", async () => {
    const screen = await newScreen(browser);
    const { page } = screen;
    await page.route("**/api/agents", async (route) => {
      const current = await (await route.fetch()).json();
      await route.fulfill({ json: { ...current, agents: [{ id: "codex", name: "Codex", kind: "codex", command: "codex", running: true, chosen: true, signedIn: true, models: [], note: null }] } });
    });
    await openScreen(screen, url, "#/:claude", "Your chosen assistant works through the comments.");
    await page.getByText("Your chosen assistant works through the comments.", { exact: false }).scrollIntoViewIfNeeded();
    await expectScreen(screen, "Your chosen assistant works through the comments.", "assistant-guide");
    await page.getByText("Pass a run's review", { exact: true }).scrollIntoViewIfNeeded();
    await expectScreen(screen, "Pass a run's review", "owner-review");
  });

  it("Settings: opens from the top bar with accounts, producers and the engine", async () => {
    const screen = await newScreen(browser);
    await openScreen(screen, url, "#/", SEED.project);
    await screen.page.locator("header button[title^='Settings']").click();
    await screen.page.getByRole("dialog").getByText("Advanced", { exact: true }).click();
    await screen.page.getByRole("dialog").getByText("Producers", { exact: true }).first().waitFor();
    // The panel slides in from the right: it is judged (and saved) once it has stopped inside the window.
    await screen.page.waitForFunction(() => {
      const r = document.querySelector("[role=dialog]")?.getBoundingClientRect();
      return !!r && r.width > 0 && r.right <= window.innerWidth + 1 && r.left >= 0;
    });
    await expectScreen(screen, "Assistant, folders, downloads, look and help.", "settings");
  });

  it("Settings → Storage: lists what takes room, and Clear on a row frees what it said (696)", async () => {
    const { root } = inject("studio");
    // Old snapshots of the seeded composition, 3 MB of them, where the snapshot tool leaves them.
    const snaps = path.join(root, "store", "compositions", SEED.composition, ".hyper", "snapshots", "16x9-e2e");
    mkdirSync(snaps, { recursive: true });
    writeFileSync(path.join(snaps, "frame.png"), Buffer.alloc(3_000_000, 1));
    const before = await api<StorageView>("storage");
    const row = before.rows.find((r) => r.id === "snapshots")!;
    expect(row.bytes).toBeGreaterThanOrEqual(3_000_000);
    // The cache is the run's own folder, not the store or the program's folder.
    expect(before.cacheDir).toBe(path.join(root, "cache"));

    const screen = await newScreen(browser);
    const { page } = screen;
    await openScreen(screen, url, "#/", SEED.project);
    await page.locator("header button[title^='Settings']").click();
    const dialog = page.getByRole("dialog");
    await page.waitForFunction(() => {
      const r = document.querySelector("[role=dialog]")?.getBoundingClientRect();
      return !!r && r.width > 0 && r.right <= window.innerWidth + 1 && r.left >= 0;
    });
    await dialog.getByTestId("storage-models").scrollIntoViewIfNeeded();
    await expectScreen(screen, "Free on the disk:", "storage");
    const line = dialog.getByTestId("storage-snapshots");
    await line.getByRole("button", { name: "Clear", exact: true }).click();
    // Asked twice: the second button names what it frees.
    await line.getByRole("button", { name: /^Clear \d/ }).click();
    await page.mouse.move(10, 10);
    await expectScreen(screen, /Snapshots: freed [\d.]+ MB\./, "storage-cleared");
    const after = await eventually(() => api<StorageView>("storage"), (v) => v.rows.find((r) => r.id === "snapshots")?.bytes === 0, "the snapshots row going to 0");
    expect(after.rows.find((r) => r.id === "snapshots")!.bytes).toBe(0);
    expect(existsSync(snaps)).toBe(false);
  });
});

describe("the four core paths", () => {
  it("open a project: from Projects into its page, then into its composition's studio", async () => {
    const screen = await newScreen(browser);
    const { page } = screen;
    await openScreen(screen, url, "#/", SEED.project);
    await page.locator(`main a[href="#/:compositions?project=${SEED.project}"]`).click();
    await expectScreen(screen, "Clips1", "project");
    expect(page.url()).toContain(`project=${SEED.project}`);
    await page.locator("main a", { hasText: SEED.title }).first().click();
    await expectScreen(screen, "This video", "studio");
    await page.getByRole("button", { name: `${SEED.title}, menu` }).waitFor();
    expect(page.url()).toContain(SEED.composition);
  });

  it("a new page opens at its top, and Back returns to where you were (787)", async () => {
    const screen = await newScreen(browser);
    const { page } = screen;
    // A phone held sideways: both pages are taller than the window.
    await page.setViewportSize({ width: 390, height: 320 });
    await openScreen(screen, url, "#/", SEED.project);
    const card = page.locator(`main a[href="#/:compositions?project=${SEED.project}"]`);
    const y = () => page.evaluate(() => window.scrollY);
    await card.scrollIntoViewIfNeeded();
    await page.evaluate(() => window.scrollTo(0, 150));
    expect(await y()).toBe(150);
    await card.evaluate((a: HTMLElement) => a.click());
    await page.getByRole("tab", { name: /^Clips/ }).waitFor();
    expect(await y()).toBe(0);
    await page.goBack();
    await card.waitFor();
    await expect.poll(y).toBe(150);
  });

  it("edit: a rename in the studio reaches the store and shows in the studio", async () => {
    const screen = await newScreen(browser);
    const { page } = screen;
    const renamed = `${SEED.title}, renamed`;
    await openScreen(screen, url, `#/:compositions/${SEED.composition}`, "This video");
    await page.getByRole("button", { name: `${SEED.title}, menu` }).click();
    await page.getByRole("menuitem", { name: "Rename" }).click();
    const title = page.getByRole("dialog").getByLabel("Title");
    await title.fill(renamed);
    await title.press("Enter");
    await eventually(() => api<{ title: string }>(`compositions/${SEED.composition}`), (c) => c.title === renamed, "The rename");
    await page.getByRole("button", { name: `${renamed}, menu` }).waitFor();
    await expectScreen(screen, renamed);
  });

  it("script: shift-picking several words in the Script shows the phrase with Cut enabled (751)", async () => {
    const screen = await newScreen(browser);
    const { page } = screen;
    await openScreen(screen, url, `#/:compositions/${SEED.composition}`, "This video");
    await openScript(page);
    const panel = page.locator("[data-transcript-panel]");
    const word1 = panel.locator("[data-word]").nth(0);
    const word5 = panel.locator("[data-word]").nth(4);
    await word1.waitFor();
    await word1.click();
    await panel.locator("footer").getByText(`“${SEED.words[0]}”`).waitFor();
    await word5.click({ modifiers: ["Shift"] });
    const phrase = `“${SEED.words.slice(0, 5).join(" ")}”`;
    await expectScreen(screen, phrase, "script-shift-pick");
    expect(await panel.locator('[data-picked="true"]').count()).toBe(5);
    expect(await panel.locator("footer").getByRole("button", { name: "Cut", exact: true }).isEnabled()).toBe(true);
  });

  it("script: picking 10 words and pressing Backspace once deletes all 10 (762)", async () => {
    const compName = `${SEED.composition}-backspace`;
    await api("compositions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: compName, title: "E2E Backspace", shots: [], width: 320, height: 180 }),
    });
    await api(`compositions/${compName}/recordings`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ recording: `${SEED.folder}/${SEED.file}` }),
    });
    const screen = await newScreen(browser);
    const { page } = screen;
    await openScreen(screen, url, `#/:compositions/${compName}`, "This video");
    await openScript(page);
    const panel = page.locator("[data-transcript-panel]");
    const words = panel.locator("[data-word]");
    await words.nth(11).waitFor();
    expect(await words.count()).toBe(12);
    await words.nth(0).click();
    await words.nth(9).click({ modifiers: ["Shift"] });
    expect(await panel.locator('[data-picked="true"]').count()).toBe(10);
    await page.keyboard.press("Backspace");
    await page.waitForFunction(() => document.querySelectorAll("[data-transcript-panel] [data-word]").length === 2);
    const remaining = await words.allTextContents();
    expect(remaining.map((t) => t.trim())).toEqual(SEED.words.slice(10));
  });

  it("export: Export in the studio queues a render, and the Exports page lists it", async () => {
    const screen = await newScreen(browser);
    const { page } = screen;
    await openScreen(screen, url, `#/:compositions/${SEED.composition}`, "This video");
    await page.getByRole("button", { name: "Export", exact: true }).first().click();
    const dialog = page.getByRole("dialog");
    await dialog.getByText(/^Export /).first().waitFor();
    await dialog.getByRole("button", { name: /^Export$/ }).click();
    // Queued, rendering or done: the path is that Export reaches the queue. Whether the renderer finishes is the nightly real-renderer run's.
    await eventually(
      () => api<unknown>("jobs"),
      (jobs) => JSON.stringify(jobs).includes(`"composition":"${SEED.composition}"`),
      "A render of the composition",
    );
    await expectScreen(screen, "Exporting…", "export");
    await openScreen(screen, url, "#/:exports", SEED.title, "exports");
  });

  it("review clips: separate cut board redirects to the Clips tab, keeping a clip and clicking Export kept starts one render", async () => {
    const screen = await newScreen(browser);
    const { page } = screen;
    await openScreen(screen, url, `#/:compositions/${SEED.composition}/cuts`, "To review");
    await page.waitForFunction((project) => window.location.hash.includes(`project=${project}`) && window.location.hash.includes("tab=cuts"), SEED.project);
    await expectScreen(screen, "To review");
    await page.getByRole("button", { name: "Play" }).first().waitFor();
    await page.getByRole("button", { name: /^Keep( A)?$/ }).first().waitFor();
    await page.getByRole("button", { name: /^Reject( R)?$/ }).first().waitFor();
    if (process.env.HOMESTUDIO_TICKET_760_SHOT) await page.screenshot({ path: process.env.HOMESTUDIO_TICKET_760_SHOT });
    await page.getByRole("button", { name: /^Keep( A)?$/ }).first().click();
    type Cuts = { ranges: { id: string; name: string; state: string }[] };
    const approved = await eventually(() => api<Cuts>(`compositions/${SEED.composition}/cuts`), (c) => c.ranges.some((r) => r.name === SEED.cut && r.state === "approved"), "Approving the clip");
    const approvedId = approved.ranges.find((r) => r.name === SEED.cut)!.id;
    await expectScreen(screen, "All reviewed. 1 kept.", "cuts");
    type ExportsRes = { exports: { id: string; composition: string; cut?: string | null }[] };
    const before = await api<ExportsRes>("exports?limit=50");
    const beforeCutExports = before.exports.filter((e) => e.composition === SEED.composition && e.cut === approvedId).length;
    const exportBtn = page.getByRole("button", { name: "Export 1 kept" });
    await exportBtn.waitFor();
    await exportBtn.click();
    const after = await eventually(
      () => api<ExportsRes>("exports?limit=50"),
      (res) => res.exports.filter((e) => e.composition === SEED.composition && e.cut === approvedId).length === beforeCutExports + 1,
      "Export kept starting one render",
    );
    expect(after.exports.filter((e) => e.composition === SEED.composition && e.cut === approvedId).length).toBe(beforeCutExports + 1);
  });

  it("review clips across shows sharing clip ids: picking, approving and exporting a copy's clip acts on the copy", async () => {
    const copyName = `${SEED.composition}-copy`;
    const copied = await api<{ name: string; title: string }>(`compositions/${SEED.composition}/copy`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ to: copyName, width: 1080, height: 1920 }),
    });
    type Cuts = { ranges: { id: string; name: string; state: string }[] };
    const origCuts = await api<Cuts>(`compositions/${SEED.composition}/cuts`);
    const copyCuts = await api<Cuts>(`compositions/${copyName}/cuts`);
    const sharedId = origCuts.ranges.find((r) => r.name === SEED.cut)!.id;
    expect(copyCuts.ranges.some((r) => r.id === sharedId)).toBe(true);

    // Put both shows' shared clip back to proposed so only the one we pick and approve should change.
    await api(`compositions/${SEED.composition}/cuts/ranges/${encodeURIComponent(sharedId)}/state`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ state: "proposed" }),
    });
    await api(`compositions/${copyName}/cuts/ranges/${encodeURIComponent(sharedId)}/state`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ state: "proposed" }),
    });

    const screen = await newScreen(browser);
    const { page } = screen;
    // Redirecting from the copy's cut board with ?cut=<sharedId> must qualify it and pick the copy's clip, not the original's.
    await openScreen(screen, url, `#/:compositions/${copyName}/cuts?cut=${encodeURIComponent(sharedId)}`, "To review");
    await page.waitForFunction(
      ({ project, qualified }) => window.location.hash.includes(`project=${project}`) && window.location.hash.includes("tab=cuts") && window.location.hash.includes(qualified),
      { project: SEED.project, qualified: encodeURIComponent(`${copyName}/${sharedId}`) },
    );

    // One list over both shows: picking the original show's clip and then the copy's updates ?cut= and what Keep acts on.
    const rows = page.getByRole("list", { name: "To review" }).getByRole("button");
    await expect.poll(async () => rows.count()).toBe(2);
    const watched = (ref: string) => page.waitForFunction((qualified) => window.location.hash.includes(qualified), encodeURIComponent(ref));
    const other = rows.and(page.locator(":not([aria-current])"));
    await other.click();
    await watched(`${SEED.composition}/${sharedId}`);
    await other.click();
    await watched(`${copyName}/${sharedId}`);
    if (process.env.HOMESTUDIO_TICKET_760_MULTI_SHOT) await page.screenshot({ path: process.env.HOMESTUDIO_TICKET_760_MULTI_SHOT });
    await page.getByRole("button", { name: /^Keep( A)?$/ }).click();

    await eventually(() => api<Cuts>(`compositions/${copyName}/cuts`), (c) => c.ranges.some((r) => r.id === sharedId && r.state === "approved"), "Approving the copy's clip");
    const origAfterApprove = await api<Cuts>(`compositions/${SEED.composition}/cuts`);
    expect(origAfterApprove.ranges.find((r) => r.id === sharedId)?.state).toBe("proposed");

    type ExportsRes = { exports: { id: string; composition: string; cut?: string | null }[] };
    const before = await api<ExportsRes>("exports?limit=50");
    const beforeCopyExports = before.exports.filter((e) => e.composition === copyName && e.cut === sharedId).length;
    const beforeOrigExports = before.exports.filter((e) => e.composition === SEED.composition && e.cut === sharedId).length;
    const exportBtn = page.getByRole("button", { name: "Export 1 kept" });
    await exportBtn.waitFor();
    await exportBtn.click();

    const after = await eventually(
      () => api<ExportsRes>("exports?limit=50"),
      (res) => res.exports.filter((e) => e.composition === copyName && e.cut === sharedId).length === beforeCopyExports + 1,
      "Export kept starting one render for the copy",
    );
    expect(after.exports.filter((e) => e.composition === copyName && e.cut === sharedId).length).toBe(beforeCopyExports + 1);
    expect(after.exports.filter((e) => e.composition === SEED.composition && e.cut === sharedId).length).toBe(beforeOrigExports);
  });

  it("review clips cut from a recording: its links open the Clips tab with the clip on it, and approving it starts one render", async () => {
    // As `panel-coke-jab-1` in the owner's store: a composition whose meta:source is a library recording, held by no run.
    const recording = `${SEED.folder}/${SEED.file}`;
    const json = { "content-type": "application/json" };
    for (const [name, title, from] of [["jab-1", "Jab one", 0.5], ["jab-2", "Jab two", 3]] as const) {
      await api("compositions", { method: "POST", headers: json, body: JSON.stringify({ name, title, shots: [], width: 1080, height: 1920 }) });
      await api(`compositions/${name}/recordings`, { method: "POST", headers: json, body: JSON.stringify({ recording }) });
      await api(`compositions/${name}`, { method: "PATCH", headers: json, body: JSON.stringify({ meta: { project: SEED.project, source: JSON.stringify({ source: recording, kind: "recording", from, to: from + 2 }) } }) });
    }
    type Cuts = { kind: string; cuts: { name: string; state: string }[] };
    const listed = await api<Cuts>(`compositions/${encodeURIComponent(recording)}/cuts`);
    expect(listed).toMatchObject({ kind: "recording", cuts: [{ name: "jab-1", state: "proposed" }, { name: "jab-2", state: "proposed" }] });

    const onClips = (page: Page, cut: string) =>
      page.waitForFunction(
        ({ project, cut }) => {
          const params = new URLSearchParams(window.location.hash.split("?")[1]);
          return params.get("project") === project && params.get("tab") === "cuts" && (params.get("cut") ?? "").endsWith(cut);
        },
        { project: SEED.project, cut },
      );
    const screen = await newScreen(browser);
    const { page } = screen;
    const section = page.getByRole("region", { name: "Clips", exact: true });

    // "Cut from recordings" on Compositions, which names the recording and no clip.
    await openScreen(screen, url, "#/:compositions", "Cut from recordings");
    await page.getByRole("navigation", { name: "Cuts of recordings" }).getByRole("link", { name: recording }).click();
    await section.waitFor();
    // "Cut of …" on the clip's card, then "All clips of …" in its studio: each opens on that clip, the second one, not the first in the lane.
    await openScreen(screen, url, "#/:compositions", "Cut from recordings");
    await page.locator(`main a[href*="cut=jab-2"]`).first().click();
    await onClips(page, "jab-2");
    await section.getByRole("button", { name: /^Keep( A)?$/ }).waitFor();
    await openScreen(screen, url, "#/:compositions/jab-2", `All clips of ${recording}`);
    await page.getByRole("link", { name: `All clips of ${recording}` }).click();
    await onClips(page, "jab-2");
    await section.getByRole("button", { name: /^Keep( A)?$/ }).waitFor();
    await expectScreen(screen, "Jab two", "recording-cuts");
    // The clip the link named is the one watched, whichever source it is of.
    await page.getByRole("heading", { name: "Jab two" }).waitFor();
    if (process.env.HOMESTUDIO_TICKET_760_RECORDING_SHOT) await page.screenshot({ path: process.env.HOMESTUDIO_TICKET_760_RECORDING_SHOT });

    // The tab's count holds them: one clip of the show, one of its copy, two of the recording.
    await page.getByRole("tab", { name: /^Clips\s*4$/ }).waitFor();
    // No run holds it, so approving it is rendering it, at 9:16.
    type ExportsRes = { exports: { composition: string }[] };
    const rendersOf = async (name: string) => (await api<ExportsRes>("exports?limit=50")).exports.filter((e) => e.composition === name).length;
    expect(await rendersOf("jab-2")).toBe(0);
    await section.getByRole("button", { name: /^Keep( A)?$/ }).click();
    await eventually(() => rendersOf("jab-2"), (n) => n === 1, "Approving the recording's clip starting one render");
    expect(await rendersOf("jab-1")).toBe(0);
  });
});

describe("the suite itself", () => {
  // The Done-when of the ticket that made this suite: a page made to throw fails it. A page's code made to throw as it loads,
  // in the browser only, must make the same check every page above passes fail, with the reason.
  it("fails a page made to throw on purpose", async () => {
    const screen = await newScreen(browser);
    await screen.page.route(/\/assets\/ExportsView-[^/]+\.js$/, async (route) => {
      const real = await route.fetch();
      await route.fulfill({ response: real, body: `throw new Error("thrown on purpose by the e2e suite");\n${await real.text()}` });
    });
    const failure = await openScreen(screen, url, "#/:exports", /No exports yet|videos? exported/).then(
      () => null,
      (e: Error) => e.message,
    );
    expect(failure).toMatch(/This page didn't load|threw/);
    expect(failure).toContain("thrown on purpose");
  });
});
