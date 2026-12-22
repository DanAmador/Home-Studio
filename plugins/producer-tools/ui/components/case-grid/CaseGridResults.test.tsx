// @vitest-environment jsdom
// What a filmed cell says about its take: a mark with a word, the note on hover, the day; the filter and the counts above the table.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ExperimentCase, ShotSummary } from "@homestudio/contract/api";
import { CaseGrid } from "./CaseGrid";
import { caseGrid } from "./model";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** Five cases in a 3 by 2 grid: worked, nothing, broke, a take with no result, and one never filmed. */
const cases: ExperimentCase[] = [1, 2, 3].flatMap((speed) => ["s", "m"].map((size) => ({ name: `speed-${speed}-size-${size}`, values: { speed, size }, parameters: { speed, size }, check: null })));
const take = (name: string, result?: { status: string; note?: string }) =>
  ({ id: `grid/${name}`, producer: "p", name, group: "grid", case: name, take: null, clip: null, review: "new", media: "none", filmedAt: "2026-12-01T10:00:00Z", result: result ?? null, values: null, health: [] }) as unknown as ShotSummary;
const shots = [
  take("speed-1-size-s", { status: "worked", note: "Hit the target" }),
  take("speed-1-size-m", { status: "nothing" }),
  take("speed-2-size-s", { status: "broke", note: "Crashed on load" }),
  take("speed-2-size-m"),
];

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const draw = () => act(() => root.render(<CaseGrid producer="p" model={caseGrid("grid", cases, shots)} />));
const cell = (name: string) => host.querySelector<HTMLElement>(`td[data-case="${name}"]`)!;
const shown = () => [...host.querySelectorAll<HTMLElement>("td[data-case]")].map((td) => td.dataset.case);
const setFilter = (value: string) =>
  act(() => {
    const select = host.querySelector<HTMLSelectElement>('select[aria-label="Show"]')!;
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(select, value);
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });

describe("a cell shows how its take went and when", () => {
  it("marks worked, did nothing and broke with a word, and leaves a take with no result at its date", () => {
    draw();
    const worked = cell("speed-1-size-s").querySelector("[data-result]")!;
    expect(worked.getAttribute("data-result")).toBe("worked");
    expect(worked.textContent).toContain("Worked");
    expect(worked.getAttribute("title")).toBe("Hit the target");
    expect(cell("speed-1-size-m").querySelector("[data-result]")!.textContent).toContain("Did nothing");
    const broke = cell("speed-2-size-s").querySelector("[data-result]")!;
    expect(broke.textContent).toContain("Broke");
    expect(broke.getAttribute("title")).toBe("Crashed on load");
    const bare = cell("speed-2-size-m");
    expect(bare.querySelector("[data-result]")).toBeNull();
    expect(bare.textContent).toContain("2026-12-01");
    expect(worked.parentElement!.textContent).toContain("2026-12-01");
    expect(cell("speed-3-size-s").textContent).toBe("Not filmed");
  });

  it("keeps only the cells that did nothing or broke when the filter says so", () => {
    draw();
    expect(shown()).toHaveLength(6);
    setFilter("failing");
    expect(shown().filter((n) => cell(n!).querySelector("[data-result]"))).toEqual(["speed-1-size-m", "speed-2-size-s"]);
    expect(host.querySelectorAll("[data-result]")).toHaveLength(2);
    expect(host.textContent).not.toContain("Worked");
    setFilter("unfilmed");
    expect(host.querySelectorAll("img, [data-result]")).toHaveLength(0);
    expect(host.textContent).toContain("Not filmed");
  });

  it("counts each outcome on the first line, from the same cells", () => {
    draw();
    const counts = Object.fromEntries([...host.querySelectorAll<HTMLElement>("[data-count]")].map((e) => [e.dataset.count, e.textContent]));
    expect(counts).toEqual({ worked: "1 worked", nothing: "1 did nothing", broke: "1 broke", unmarked: "1 no result", unfilmed: "2 not filmed" });
    expect(host.querySelector("[data-counts]")).toBe(host.querySelector("[data-grid]")!.firstElementChild);
    // The counts stand while the filter narrows the cells.
    setFilter("failing");
    expect(host.querySelector('[data-count="worked"]')!.textContent).toBe("1 worked");
  });
});
