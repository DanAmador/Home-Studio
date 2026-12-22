// @vitest-environment jsdom
// Ticking a grid's cells and pressing Film, drawn into a real DOM. The films route is stubbed here; CaseGrid.test.tsx sends the
// same request to a real engine's films route and reads its queue back.
import { readFileSync } from "node:fs";
import path from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExperimentCase, FilmJob, FilmJobRequest, ShotSummary, Workflow, WorkflowRun, WorkflowRunRequest } from "@homestudio/contract/api";
import { api, ApiError } from "@/lib/api";
import { runHref } from "@/lib/route";
import { CaseGridPanel } from "./CaseGridPanel";
import { hashWithTicks, ticksOf } from "./film";
import { caseGrid } from "./model";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** Three values down the side, two across: six cases, as the engine names them. */
const cases: ExperimentCase[] = [1, 2, 3].flatMap((speed) => ["s", "m"].map((size) => ({ name: `speed-${speed}-size-${size}`, values: { speed, size }, parameters: { seconds: 4, speed, size }, check: null })));
const shot = (name: string, outdated = false) =>
  ({ id: `grid/${name}`, producer: "p", name, group: "grid", case: name, take: null, clip: null, review: "new", media: "clip", filmedAt: "2026-12-01T00:00:00Z", values: null, health: outdated ? [{ code: "outdated", level: "warn", message: "Its recipe changed." }] : [] }) as unknown as ShotSummary;
const job = (shotId: string, state: FilmJob["state"], over: Partial<FilmJob> = {}) =>
  ({ kind: "film", lane: "films", id: `j-${shotId}-${state}`, producer: "p", recipe: "cover", parameters: {}, shot: shotId, state, attempts: 0, refusals: [], progress: null, outcome: null, problems: [], parent: null, requestedBy: "ui", worker: "p/w", commits: { producer: null, homestudio: null }, filmStarted: false, cancelling: false, handle: null, enqueuedAt: "2026-12-03T10:00:00Z", startedAt: null, endedAt: null, ...over }) as FilmJob;

let host: HTMLDivElement;
let root: Root;
let sent: FilmJobRequest[];
let runs: { id: string; request: WorkflowRunRequest }[];
let workflows: Workflow[];

/** The Game configuration's Short of takes, as it ships: the workflow Make short starts. */
const shortOfTakes = JSON.parse(readFileSync(path.resolve(import.meta.dirname, "../../../../../packages/engine/test/plugins/samples/configurations/game/workflows/short-of-takes.json"), "utf8")) as Workflow;

beforeEach(() => {
  window.location.hash = "#/:compositions?project=Demo&tab=recipes";
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  sent = [];
  runs = [];
  workflows = [];
  vi.spyOn(api, "workflows").mockImplementation(async () => workflows);
  vi.spyOn(api, "runWorkflow").mockImplementation(async (id, request) => {
    runs.push({ id, request });
    return { id: "run-1" } as WorkflowRun;
  });
  vi.spyOn(api, "film").mockImplementation(async (request) => {
    sent.push(request);
    return job(request.shot!, "queued");
  });
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

async function draw(shots: ShotSummary[] = [], jobs: FilmJob[] = []) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <CaseGridPanel producer="p" recipe="cover" model={caseGrid("grid", cases, shots)} jobs={jobs} />
      </QueryClientProvider>,
    );
  });
}
const box = (label: string) => host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
const click = async (el: HTMLElement) => act(async () => el.click());
const filmButton = () => [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Film"))!;
const tickedCells = () => [...host.querySelectorAll<HTMLInputElement>("td input[type=checkbox]")].filter((i) => i.checked).map((i) => i.getAttribute("aria-label")!.replace("Tick ", ""));

describe("ticking a grid's cells and pressing Film", () => {
  it("queues only the ticked cases with no current take, each with its own values", async () => {
    await draw([shot("speed-1-size-s")]);
    for (const name of ["speed-1-size-s", "speed-2-size-m", "speed-3-size-s"]) await click(box(`Tick ${name}`));
    expect(tickedCells()).toEqual(["speed-1-size-s", "speed-2-size-m", "speed-3-size-s"]);
    await click(filmButton());
    expect(sent).toEqual([
      { producer: "p", recipe: "cover", parameters: { seconds: 4, speed: 2, size: "m" }, shot: "grid/speed-2-size-m" },
      { producer: "p", recipe: "cover", parameters: { seconds: 4, speed: 3, size: "s" }, shot: "grid/speed-3-size-s" },
    ]);
    expect(host.textContent).toContain("Queued 2 films. 1 already had a current take.");
  });

  it("films again a case whose take is outdated, beside it when its name is taken", async () => {
    vi.mocked(api.film).mockImplementation(async (request) => {
      sent.push(request);
      if (request.shot === "grid/speed-1-size-s") throw new ApiError(409, "The shot already exists.", "conflict");
      return job(request.shot!, "queued");
    });
    await draw([shot("speed-1-size-s", true)]);
    await click(box("Tick speed-1-size-s"));
    await click(filmButton());
    expect(sent.map((r) => r.shot)).toEqual(["grid/speed-1-size-s", "grid/speed-1-size-s-2"]);
  });

  it("ticks every cell of a row from its header, and unticks them again", async () => {
    await draw();
    await click(box("Tick row 2"));
    expect(tickedCells()).toEqual(["speed-2-size-s", "speed-2-size-m"]);
    expect(box("Tick row 2").checked).toBe(true);
    await click(box("Tick column m"));
    expect(tickedCells()).toEqual(["speed-1-size-m", "speed-2-size-s", "speed-2-size-m", "speed-3-size-m"]);
    await click(box("Tick row 2"));
    expect(tickedCells()).toEqual(["speed-1-size-m", "speed-3-size-m"]);
  });

  it("shows each cell's film as the queue has it: waiting, filming, failed with why on hover", async () => {
    const failed = job("grid/speed-3-size-s", "failed", { problems: [{ code: "invalid_parameter", parameter: "size", message: "No such size." }] as FilmJob["problems"] });
    await draw([], [job("grid/speed-1-size-s", "queued"), job("grid/speed-2-size-m", "filming"), failed]);
    const phase = (name: string) => host.querySelector(`td[data-case="${name}"] [data-phase]`);
    expect(phase("speed-1-size-s")?.getAttribute("data-phase")).toBe("waiting");
    expect(phase("speed-1-size-s")?.textContent).toContain("Waiting");
    expect(phase("speed-2-size-m")?.getAttribute("data-phase")).toBe("filming");
    expect(phase("speed-3-size-s")?.getAttribute("data-phase")).toBe("failed");
    expect(phase("speed-3-size-s")?.getAttribute("title")).toBe("No such size.");
    expect(phase("speed-1-size-m")).toBeNull();
  });

  it("keeps a failed cell ticked and queues it again on the next Film; a waiting one is not queued twice", async () => {
    window.location.hash = hashWithTicks(window.location.hash, ["grid/speed-3-size-s", "grid/speed-1-size-s"]);
    await draw([], [job("grid/speed-3-size-s", "failed"), job("grid/speed-1-size-s", "queued")]);
    expect(tickedCells()).toEqual(["speed-1-size-s", "speed-3-size-s"]);
    await click(filmButton());
    expect(sent.map((r) => r.shot)).toEqual(["grid/speed-3-size-s"]);
  });

  it("keeps its ticks in the page's address, so a reload shows the same ticks", async () => {
    await draw();
    await click(box("Tick speed-1-size-m"));
    await click(box("Tick speed-3-size-s"));
    expect(window.location.hash).toBe("#/:compositions?project=Demo&tab=recipes&ticks=grid/speed-1-size-m,grid/speed-3-size-s");
    // A reload: the page drawn again from nothing but its address.
    act(() => root.unmount());
    root = createRoot(host);
    await draw();
    expect(tickedCells()).toEqual(["speed-1-size-m", "speed-3-size-s"]);
    expect(ticksOf(window.location.hash)).toEqual(new Set(["grid/speed-1-size-m", "grid/speed-3-size-s"]));
  });
});

describe("Make short on the grid", () => {
  const filmed = ["speed-1-size-s", "speed-1-size-m", "speed-2-size-s", "speed-2-size-m", "speed-3-size-s"].map((n) => shot(n));
  const makeShort = () => [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Make short"));
  const startButton = () => host.querySelector<HTMLButtonElement>('form[aria-label="Make short"] button[type="submit"]')!;
  const type = async (label: string, text: string) => {
    const input = host.querySelector<HTMLInputElement>(`form input[aria-label="${label}"]`)!;
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      set.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  const order = (name: string) => host.querySelector(`td[data-case="${name}"] [data-order]`)?.textContent ?? null;

  it("starts the workflow once with the ticked takes in the order ticked, the title typed, and opens the run's page", async () => {
    workflows = [shortOfTakes];
    await draw(filmed);
    for (const name of ["speed-3-size-s", "speed-1-size-m", "speed-2-size-s"]) await click(box(`Tick ${name}`));
    // Each ticked cell shows its place in the short.
    expect([order("speed-3-size-s"), order("speed-1-size-m"), order("speed-2-size-s"), order("speed-1-size-s")]).toEqual(["1", "2", "3", null]);
    expect(makeShort()?.textContent).toContain("Make short of 3");
    await click(makeShort()!);
    // Title is asked for: Start waits for one.
    expect(startButton().disabled).toBe(true);
    await type("Title", "Three builds, one range");
    await type("Description", "Each take as the grid filmed it.");
    await click(startButton());
    expect(runs).toEqual([
      {
        id: "short-of-takes",
        request: {
          input: {
            shots: [
              { kind: "shots", id: "grid/speed-3-size-s", data: { producer: "p", case: "speed-3-size-s" } },
              { kind: "shots", id: "grid/speed-1-size-m", data: { producer: "p", case: "speed-1-size-m" } },
              { kind: "shots", id: "grid/speed-2-size-s", data: { producer: "p", case: "speed-2-size-s" } },
            ],
            title: { kind: "text", id: "Three builds, one range" },
            description: { kind: "text", id: "Each take as the grid filmed it." },
          },
        },
      },
    ]);
    expect(window.location.hash).toBe(runHref("run-1"));
  });

  it("keeps the tick order in the address, so a reload plays them in the same order", async () => {
    workflows = [shortOfTakes];
    await draw(filmed);
    for (const name of ["speed-3-size-s", "speed-1-size-s"]) await click(box(`Tick ${name}`));
    expect(window.location.hash).toContain("ticks=grid/speed-3-size-s,grid/speed-1-size-s");
    act(() => root.unmount());
    root = createRoot(host);
    await draw(filmed);
    expect([order("speed-3-size-s"), order("speed-1-size-s")]).toEqual(["1", "2"]);
  });

  it("refuses ticked cells with no take in one line that names them, and sends nothing", async () => {
    workflows = [shortOfTakes];
    await draw(filmed);
    for (const name of ["speed-1-size-s", "speed-3-size-m", "speed-2-size-m"]) await click(box(`Tick ${name}`));
    await click(makeShort()!);
    const alert = host.querySelectorAll('[role="alert"]');
    expect(alert).toHaveLength(1);
    expect(alert[0]!.textContent).toBe("Not filmed yet, so not in a short: speed-3-size-m. Film or untick it first.");
    expect(host.querySelector('form[aria-label="Make short"]')).toBeNull();
    expect(runs).toEqual([]);
  });

  it("is not offered when no workflow of the configuration takes a list of shots", async () => {
    workflows = [{ ...shortOfTakes, id: "other", inputs: { recording: "recording" }, form: {} }, { ...shortOfTakes, id: "hidden", hidden: true }];
    await draw(filmed);
    await click(box("Tick speed-1-size-s"));
    expect(filmButton()).toBeTruthy();
    expect(makeShort()).toBeUndefined();
  });
});
