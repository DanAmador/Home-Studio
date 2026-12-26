// @vitest-environment jsdom
// The editor on the real engine's recorded answers, as a plain user's and as the owner's: its screen, its menus, its
// panels, ⌘K and the ? sheet say none of the old words (850).
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ParameterSpec } from "@homestudio/contract";
import { openStudio, ownerAnswers, type Answers, type OpenStudio } from "@/test-studio";
import answers from "@/lib/fixtures/show-studio-api.json";
import { clipMenu, MENU_LINES } from "@/components/studio/toolbar";
import type { Lane } from "@/components/recipe-editor/layout";
import { Timeline } from "@/components/recipe-editor/timeline";
import { MomentLane } from "@/components/studio/moment-lane";
import { momentsOf, targetOf } from "@/components/studio/moments";
import { StudioDnd } from "@/components/studio/timeline-dnd";

/** Go inside, Cue, Moments, Film again, Prep, Tracks, and "cut" as a thing rather than the act. */
const OLD = /\bgo(es|ing)? inside\b|\bcues?\b|\bmoments?\b|\bprep(s|ped|ping)?\b|\bfilm(s|ed|ing)?( \w+){0,3} again\b|\bre-?film\w*|\btracks?\b|\b(a|an|the|this|that|these|every|each|new|whole|previous|next|kept|proposed|picked) cuts?\b|(^|· )cuts\b/i;

/** The recorded show with a zoom on its clip, so that an effect can be picked and right-clicked. */
const detail = answers["/api/compositions/e2e-cut"];
const zoomed: Answers = {
  "/api/compositions/e2e-cut": { ...detail, shotsInOrder: detail.shotsInOrder.map((s) => ({ ...s, elements: [{ id: "z1", kind: "zoom", start: 1, duration: 2, words: [], props: {} }] })) },
};

/** Everything a person can read on the page, or be read: text, and the labels, titles and hints of what's there. */
function said(): string[] {
  const out: string[] = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) if (!node.parentElement?.closest("script,style")) out.push(node.nodeValue ?? "");
  for (const el of document.body.querySelectorAll("*")) for (const a of ["aria-label", "title", "placeholder", "alt"]) out.push(el.getAttribute(a) ?? "");
  return out.map((s) => s.replace(/\s+/g, " ").trim()).filter(Boolean);
}

const seen = new Set<string>();
function plain(screen: string) {
  const lines = said();
  lines.forEach((l) => seen.add(l));
  expect(lines.filter((l) => OLD.test(l)), screen).toEqual([]);
}

let studio: OpenStudio | null = null;
afterEach(async () => {
  await studio?.close();
  studio = null;
  seen.clear();
});

const key = (target: EventTarget, init: KeyboardEventInit) => act(async () => void target.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init })));
const escape = () => key(document.activeElement ?? document.body, { key: "Escape" });
const lines = () => [...document.querySelectorAll("[role^=menuitem]")].map((i) => (i.textContent ?? "").trim());

/** Every button that opens a menu, opened in turn; how many there were. */
async function menus(screen: string): Promise<number> {
  const triggers = [...document.querySelectorAll<HTMLElement>("button[aria-haspopup=menu]:not(:disabled)")];
  for (const t of triggers) {
    if (!t.isConnected) continue;
    await key(t, { key: "Enter" });
    plain(`${screen}, menu ${t.getAttribute("aria-label") ?? t.textContent}`);
    await escape();
  }
  return triggers.length;
}

/** A right-click on what `selector` names: its menu's lines. */
async function rightClick(selector: string): Promise<string[]> {
  const { until } = studio!;
  const el = await until(() => document.querySelector(selector), selector);
  await act(async () => void el.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 10, clientY: 10 })));
  await until(() => document.querySelector("[role=menuitem]"), `the menu of ${selector}`);
  const shown = lines();
  plain(`the right-click menu of ${selector}`);
  await escape();
  await until(() => !document.querySelector("[role=menu]"), "the menu gone");
  return shown;
}

/** A pick, by the press and the click a mouse makes. */
async function pick(selector: string) {
  const el = await studio!.until(() => document.querySelector<HTMLElement>(selector), selector);
  await act(async () => {
    el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }));
    el.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }));
    el.click();
  });
}

async function walk(change: Answers) {
  studio = await openStudio({ ...zoomed, ...change });
  const { host, until } = studio;
  await until(() => host.querySelector("[data-word]"), "the script's words");
  await until(() => host.querySelector("button[data-clip]"), "the clip");
  plain("at rest");
  expect(await menus("at rest")).toBeGreaterThan(2);

  for (const name of ["Script", "Media", "Text", "Audio"]) {
    const tab = [...document.querySelectorAll<HTMLElement>("[role=tab]")].find((t) => t.textContent?.trim() === name);
    if (!tab) continue;
    await act(async () => {
      tab.focus();
      tab.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
      tab.click();
    });
    plain(`the ${name} panel`);
    await menus(`the ${name} panel`);
  }

  // A clip, the effect on it, and the voice's sound.
  for (const selector of ["button[data-clip]", "[data-cue]", "[data-sound]"]) {
    await pick(selector);
    plain(`${selector} picked`);
    await menus(`${selector} picked`);
  }
  expect((await rightClick("[data-cue]")).join("\n")).toContain("Delete");
  await rightClick("[data-sound]");
  await pick("button[data-clip]");
  const clip = await rightClick("button[data-clip]");
  expect(clip.length, clip.join("\n")).toBeLessThanOrEqual(MENU_LINES);
  expect(clip.join("\n")).toContain("Open");

  await key(document.body, { key: "k", code: "KeyK", metaKey: true });
  await until(() => document.querySelector("[cmdk-list]"), "⌘K");
  plain("⌘K");
  await escape();
  await until(() => !document.querySelector("[cmdk-list]"), "⌘K gone");

  await key(document.body, { key: "?", code: "Slash", shiftKey: true });
  await until(() => document.querySelector("[data-key]"), "the ? sheet");
  plain("the ? sheet");
  // The walk reached the View menu and what a picked clip, effect and sound offer.
  expect([...seen].join("\n")).toContain("Show captions");
  return [...document.querySelectorAll("[role=dialog]")].map((d) => d.textContent).join(" ");
}

describe("the editor's words", () => {
  it("are plain for someone editing a video, whose ? sheet leaves the owner's tools out", async () => {
    const sheet = await walk({});
    expect(sheet).toContain("Play and move");
    expect(sheet).toContain("Edit clips");
    // [ and ] step through the Script's lines, for anyone.
    expect(sheet).toContain("Go to the previous or the next line");
    expect(sheet).not.toMatch(/highlight picked|highlights picked|Footage and cases|recipe/i);
  });

  it("are plain in the owner's studio too, whose ? sheet has its tools", async () => {
    const sheet = await walk(ownerAnswers);
    expect([...seen].join("\n")).toContain("Show what HomeStudio found");
    expect(sheet).toContain("highlights picked");
    expect(sheet).toContain("Footage and cases");
  });

  it("are plain on a highlights row (the camera's rows are the same one), copied, pasted and taken out", async () => {
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    const jumps: ParameterSpec = { name: "jumps", type: { kind: "times" } };
    const lane = { id: "l", title: "Jump", color: "#0f0", keys: [jumps], moments: [], length: null } as unknown as Lane;
    const values = { jumps: [1, 3] };
    const moments = momentsOf({ lanes: [lane], lane: () => lane, laneOf: () => "l" }, [jumps], [], values, [], (s) => s.name);
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    const row = (id: string) =>
      act(async () =>
        root.render(
          <StudioDnd>
            <Timeline frames={300} fps={30} playhead={0} seek={() => {}} zoom={1} gutter={148}>
              <MomentLane key={id} rowId={id} title="Highlights" hint="" moments={moments} values={values} target={targetOf([jumps], [])} write={() => {}} frameOf={(sec) => sec * 30} secOf={(frame) => frame / 30} seek={() => {}} />
            </Timeline>
          </StudioDnd>,
        ),
      );
    // One at a time: the row is drawn again between two picks, as between two clicks.
    const pickBoth = async () => {
      for (const d of host.querySelectorAll("button[aria-pressed]")) await act(async () => void d.dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true })));
    };
    const press = async (init: KeyboardEventInit, message: string) => {
      await key(window, init);
      expect(host.textContent).toContain(message);
      plain(message);
    };
    await row("first");
    await pickBoth();
    await press({ key: "c", code: "KeyC", metaKey: true }, "Copied 2 highlights");
    await press({ key: "v", code: "KeyV", metaKey: true }, "Pasted 2 highlights at");
    await row("second");
    await pickBoth();
    await press({ key: "Backspace", code: "Backspace" }, "Took 2 highlights out");
    // Another row, with that still copied, says what ⌘V would do.
    await row("third");
    expect(host.textContent).toContain("⌘V pastes 2 highlights");
    plain("a row with something copied");
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  it("keeps a clip's right-click menu at ten lines when it has everything", () => {
    const all = ["split-at", "split", "trim-start", "trim-end", "unlink", "copy", "cut", "paste", "duplicate", "in", "group", "recipe", "hold", "ask", "brief", "delete"].map((id) => ({ id }));
    for (const over of [true, false]) {
      const ids = clipMenu(all, over).map((a) => a.id);
      expect(ids).toHaveLength(MENU_LINES);
      expect(ids).toEqual(expect.arrayContaining([over ? "split" : "split-at", "copy", "cut", "paste", "delete", "in", "unlink"]));
    }
  });
});
