// @vitest-environment jsdom
// Clips reviewed one after another (790), on a real engine's recorded answers (lib/fixtures/show-studio-api.json) with its one clip
// made into several. The engine here keeps what it is told, as the real one does, so each count is read back from it.
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RangeSetState } from "@homestudio/contract/api";
import answers from "@/lib/fixtures/show-studio-api.json";
import { nameOf, openStudio, type Answers, type OpenStudio } from "@/test-studio";
// The project page loads its Clips tab lazily: loading it with the test keeps that time out of the test's own wait.
import "@/views/ProjectView";
import "@/views/CutsView";

const CUTS = "/api/compositions/e2e-cut/cuts";
const RUNS = "/api/workflow-runs?project=e2e-show";
const recorded = answers[CUTS];
type Range = Omit<(typeof recorded.ranges)[number], "state"> & { runExports?: true; state: string; review?: { run: string; item: string } };

// jsdom's frames have no `sandbox`, which the video player sets as it is made.
Object.defineProperty(HTMLIFrameElement.prototype, "sandbox", { configurable: true, get: () => document.createElement("i").classList });

let page: OpenStudio | null = null;
afterEach(async () => {
  await page?.close();
  page = null;
});

/** The recorded clip as `names`, one after another, each a real range of the show. */
const clipsCalled = (...names: string[]): Range[] => names.map((name, i) => ({ ...recorded.ranges[0]!, id: `r${i}`, name, from: i, to: i + 1 }));

/** The same, each held by a run that waits on it. */
const clipsWaitedOn = (...names: string[]): Range[] => clipsCalled(...names).map((r) => ({ ...r, review: { run: "run-1", item: `finish/review@${r.id}` } }));

/** Opens the Clips tab on an engine that keeps the clips' states; `refuse` answers the next decision with an error. */
async function review(ranges: Range[], change: Answers = {}) {
  const engine = { ranges, told: [] as string[], waiting: new Set(ranges.filter((r) => r.review).map((r) => r.id)), refuse: false, runs: change[RUNS] ?? [] };
  const first: Answers = {
    [CUTS]: { ...recorded, ranges },
    [RUNS]: [],
    ...Object.fromEntries(["limit=500", "limit=500&lineage=true", "state=done&limit=500", "limit=30"].map((q) => [`/api/exports?${q}`, { exports: [], total: 0 }])),
    ...change,
  };
  page = await openStudio(first, "#/:compositions?project=e2e-show&tab=cuts");
  const recordedFetch = globalThis.fetch;
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const { pathname, search } = new URL(String(input), "http://engine");
      const set = /\/cuts\/ranges\/([^/]+)\/state$/.exec(pathname);
      if (set && init?.method === "PUT") {
        if (engine.refuse) return json({ error: "busy", message: "The show is being changed." }, 409);
        const { state } = JSON.parse(String(init.body)) as { state: RangeSetState };
        engine.told.push(`${set[1]} ${state}`);
        engine.ranges = engine.ranges.map((r) => (r.id === set[1] ? { ...r, state } : r));
        return json({ range: engine.ranges.find((r) => r.id === set[1]) });
      }
      // A run's Review answered, as the conductor does it: Continue keeps the clip and goes on to the export, a drop rejects it, and an
      // undrop has the run wait on it again. A clip names its Review only while the run waits on it.
      if (/\/workflow-runs\/[^/]+\/continue$/.test(pathname)) {
        const { item, drop, undrop } = JSON.parse(String(init!.body)) as { item: string; drop?: boolean; undrop?: boolean };
        const id = item.split("@")[1]!;
        if (engine.waiting.has(id) === !!undrop) return json({ error: "conflict", message: undrop ? `${item} isn't rejected in run run-1.` : `${item} isn't parked in run run-1.` }, 409);
        engine.told.push(`${id} run ${undrop ? "undrop" : drop ? "drop" : "continue"}`);
        if (undrop) engine.waiting.add(id);
        else engine.waiting.delete(id);
        engine.ranges = engine.ranges.map((r) => (r.id === id ? { ...r, state: undrop ? "proposed" : drop ? "rejected" : "approved", review: undrop ? { run: "run-1", item } : undefined } : r));
        return json({});
      }
      if (pathname === CUTS) return json({ ...recorded, ranges: engine.ranges });
      if (pathname + search === RUNS) return json(engine.runs);
      return recordedFetch(input, init);
    }),
  );
  const { host, until } = page;
  const section = await until(() => host.querySelector<HTMLElement>("section[aria-label=Clips]"), "the Clips tab");
  await until(() => section.querySelector("[role=radiogroup]"), "the switch");
  const rows = () => [...section.querySelectorAll<HTMLElement>("li[data-row] > button")];
  /** The switch as it reads: "To review 3", one count each. */
  const counts = () => Object.fromEntries([...section.querySelectorAll("[role=radio]")].map((r) => [/^\D+/.exec(r.textContent!)![0].trim(), Number(/\d+$/.exec(r.textContent!)?.[0] ?? 0)]));
  return {
    engine,
    section,
    until,
    rows,
    counts,
    watched: () => section.querySelector("h2")?.textContent ?? null,
    pressed: async (key: string) => act(async () => void document.body.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }))),
    click: async (name: string) => {
      const el = await until(() => [...section.querySelectorAll<HTMLElement>("button, a[href]")].find((b) => nameOf(b).replace(/ ?[AR]$/, "") === name || nameOf(b).replace(/\d+$/, "").trim() === name), name);
      await act(async () => el.click());
    },
  };
}

describe("reviewing clips one after another", () => {
  it("asks no export of a clip its run exports by itself, and counts one exported once as exported while its run betters it", async () => {
    const [a, c, d] = clipsCalled("the first bit", "the second bit", "the third bit");
    const p = await review([{ ...a!, state: "approved", runExports: true }, { ...c!, state: "stale", runExports: true }, { ...d!, state: "stale" }]);
    expect(p.counts()).toEqual({ "To review": 0, Kept: 2, Rejected: 0, Exported: 1 });
    // Only the one changed since its export, that nothing else exports.
    expect([...p.section.querySelectorAll("button")].map((x) => x.textContent)).toContain("Export 1 kept");
  });

  it("lets a clip exported before it was kept answer the run that waits on it", async () => {
    const [a] = clipsWaitedOn("the first bit");
    const p = await review([{ ...a!, state: "stale" }]);
    expect(p.counts()).toMatchObject({ "To review": 1, Kept: 0, Exported: 0 });
    await p.pressed("a");
    await p.until(() => p.engine.told.length > 0, "the run told");
    expect(p.engine.told).toEqual(["r0 run continue"]);
  });

  it("offers Undo of an early Keep until its run has exported it", async () => {
    const [a, c] = clipsCalled("the first bit", "the second bit");
    const p = await review([{ ...a!, runExports: true }, c!]);
    await p.pressed("a");
    const undo = () => [...p.section.querySelectorAll("button")].some((x) => x.textContent === "Undo");
    await p.until(undo, "Undo offered");
    p.engine.ranges = p.engine.ranges.map((r) => (r.id === "r0" ? { ...r, state: "rendered", runExports: undefined } : r));
    // The page comes back to the front, and reads its clips again.
    await act(async () => void window.dispatchEvent(new Event("visibilitychange")));
    await p.until(() => p.counts().Exported === 1, "the export read");
    expect(undo()).toBe(false);
    await p.pressed("z");
    expect(p.engine.told).toEqual(["r0 approved"]);
  });

  it("keeps a clip with A, picks the next one, and Undo brings it back", async () => {
    const p = await review(clipsCalled("the first bit", "the second bit", "the third bit"));
    await p.until(() => p.watched() === "the first bit", "the first clip");
    await p.pressed("a");
    // At once: the next clip is up before the engine has answered.
    expect(p.watched()).toBe("the second bit");
    expect(p.rows().find((r) => r.getAttribute("aria-current"))?.textContent).toContain("the second bit");
    await p.until(() => p.engine.told.includes("r0 approved"), "the engine told");
    await p.click("Undo");
    expect(p.watched()).toBe("the first bit");
    await p.until(() => p.engine.told.at(-1) === "r0 proposed", "the engine told to take it back");
    expect(p.engine.ranges.map((r) => r.state)).toEqual(["proposed", "proposed", "proposed"]);
    expect(p.rows().length).toBe(3);
  });

  it("offers no Undo after Keep on a clip its run waits on: the run has gone on to export it", async () => {
    const p = await review(clipsWaitedOn("the first bit", "the second bit"));
    await p.until(() => p.watched() === "the first bit", "the first clip");
    await p.pressed("a");
    expect(p.watched()).toBe("the second bit");
    expect(p.section.textContent).toContain("Kept “the first bit”");
    expect([...p.section.querySelectorAll("button")].map(nameOf)).not.toContain("Undo");
    await p.until(() => p.engine.told.length > 0, "the run told");
    await p.pressed("z");
    expect(p.watched()).toBe("the second bit");
    expect(p.engine.told).toEqual(["r0 run continue"]);
    expect(p.counts()).toMatchObject({ "To review": 1, Kept: 1 });
  });

  it.each([["at once", false], ["once the clips are read again", true]])("Undo after Reject has the run wait on the clip again, and Keep %s goes on with it", async (_when, wait) => {
    const p = await review(clipsWaitedOn("the first bit", "the second bit"));
    await p.until(() => p.watched() === "the first bit", "the first clip");
    const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 100))));
    await p.pressed("r");
    await p.until(() => p.engine.told.includes("r0 run drop"), "the run told");
    // The page has read the clip as rejected, with no Review of its own any more.
    await settle();
    await p.click("Undo");
    expect(p.watched()).toBe("the first bit");
    if (wait) {
      await p.until(() => p.engine.told.includes("r0 run undrop"), "the run told to take it back");
      await settle();
      expect(p.counts()).toMatchObject({ "To review": 2, Rejected: 0 });
    }
    await p.pressed("a");
    await p.until(() => p.engine.told.length === 3, "the run told to go on");
    expect(p.engine.told).toEqual(["r0 run drop", "r0 run undrop", "r0 run continue"]);
    await settle();
    expect(p.counts()).toMatchObject({ "To review": 1, Kept: 1, Rejected: 0 });
  });

  it("every count agrees after each decision", async () => {
    const p = await review(clipsCalled("one bit", "two bit", "three bit", "four bit"));
    await p.until(() => p.watched() === "one bit", "the first clip");
    /** The switch, the list under each of its choices, the Export button and the project's own tab, against what the engine holds. */
    const agree = async (review: number, kept: number, rejected: number) => {
      const all = { "To review": review, Kept: kept, Rejected: rejected, Exported: 0 };
      expect(p.counts()).toEqual(all);
      expect(p.rows().length).toBe(review);
      const button = [...p.section.querySelectorAll("button")].map((b) => b.textContent!).find((t) => /^Export \d+ kept$/.test(t));
      expect(button ?? null).toBe(kept ? `Export ${kept} kept` : null);
      const held = () => ["proposed", "approved", "rejected"].map((s) => p.engine.ranges.filter((r) => r.state === s).length);
      await p.until(() => held().join() === [review, kept, rejected].join(), "the engine holding the same");
      // And still, once the page has read it all again.
      await act(async () => void (await new Promise((r) => setTimeout(r, 100))));
      expect(p.counts()).toEqual(all);
    };
    await agree(4, 0, 0);
    await p.pressed("a");
    await agree(3, 1, 0);
    await p.pressed("r");
    await agree(2, 1, 1);
    await p.pressed("z");
    await agree(3, 1, 0);
    await p.pressed("a");
    await p.pressed("a");
    await p.pressed("r");
    await p.until(() => p.section.textContent!.includes("All reviewed. 3 kept, 1 rejected."), "the end of the review");
    await agree(0, 3, 1);
    await p.click("Kept");
    expect(p.rows().length).toBe(3);
    await p.click("Rejected");
    expect(p.rows().length).toBe(1);
  });

  it("a decision the engine refuses is said, and the clip waits again", async () => {
    const p = await review(clipsCalled("one bit", "two bit"));
    await p.until(() => p.watched() === "one bit", "the first clip");
    p.engine.refuse = true;
    await p.pressed("r");
    const alert = await p.until(() => p.section.querySelector("[role=alert]"), "the refusal");
    expect(alert.textContent).toContain("Couldn’t reject “one bit”");
    expect(p.counts()).toMatchObject({ "To review": 2, Rejected: 0 });
  });

  it("a run still finding clips adds them at the end and never moves the one watched", async () => {
    const found = clipsCalled("found early", "watched now", "found late");
    const p = await review([found[1]!], { [RUNS]: [{ id: "run-1", workflow: "find-clips", state: "running", startedAt: "2026-12-24T08:00:00.000Z", project: "e2e-show", counts: {}, finding: true }] });
    await p.until(() => p.watched() === "watched now", "the first clip found");
    await p.until(() => p.section.textContent!.includes("Still finding clips…"), "that the run is still finding");
    // Both arrive, one from before the clip watched; the page reads them with the next decision's answer.
    p.engine.ranges = found;
    await p.pressed("a");
    await p.until(() => p.rows().length === 2, "the clips found since");
    await p.click("Undo");
    await p.until(() => p.rows().length === 3, "all three");
    expect(p.watched()).toBe("watched now");
    expect(p.rows().map((r) => r.textContent!.replace(/\d+:\d+.*$/, ""))).toEqual(["watched now", "found early", "found late"]);
  });

  it("says so when the original video is gone, in place of a black picture", async () => {
    const library = answers["/api/library"];
    const gone = { ...library, folders: library.folders.map((f) => ({ ...f, recordings: f.recordings.map((r) => ({ ...r, missing: true })) })) };
    const p = await review(clipsCalled("one bit"), { "/api/library": gone });
    const said = await p.until(() => p.section.querySelector("[role=alert]"), "that it is gone");
    expect(said.textContent).toContain("The original video is gone");
    expect(p.section.querySelectorAll("[data-clip-player]").length).toBe(0);
  });

  it("opens the small changes in place, with the whole composition one link away", async () => {
    const p = await review(clipsCalled("one bit", "two bit"));
    await p.until(() => p.watched() === "one bit", "the first clip");
    await p.click("Edit");
    const panel = await p.until(() => p.section.querySelector<HTMLElement>("section[aria-label='Small changes']"), "the small changes");
    const names = [...panel.querySelectorAll("button, a[href]")].map(nameOf);
    expect(names).toEqual(expect.arrayContaining(["Start a word earlier", "End a word later", "Frame it further left", "Frame it further right", "Open in editor"]));
    expect(panel.querySelector("input")!.value).toBe("one bit");
    expect([...panel.querySelectorAll("a[href]")].find((a) => nameOf(a) === "Open in editor")!.getAttribute("href")).toContain("e2e-cut");
    // A letter typed in the title is a letter, not a decision.
    await act(async () => void panel.querySelector("input")!.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true })));
    expect(p.watched()).toBe("one bit");
  });
});
