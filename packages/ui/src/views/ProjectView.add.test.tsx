// @vitest-environment jsdom
// Adding videos on the project's Footage tab (789): dropped files are copied in, each card saying how far it is until Ready.
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { projectFolder } from "@/components/footage/adding";
import { cardState } from "@/components/footage/state";
import answers from "@/lib/fixtures/show-studio-api.json";
import { openStudio, type OpenStudio } from "@/test-studio";

let page: OpenStudio | null = null;
afterEach(async () => {
  await page?.close();
  page = null;
  document.body.innerHTML = "";
});

/** The upload's XHR, sent nowhere: the test says how far it is and how it ends. */
class Upload {
  static all: Upload[] = [];
  upload: { onprogress?: (e: { lengthComputable: boolean; loaded: number; total: number }) => void } = {};
  onload?: () => void;
  onerror?: () => void;
  status = 0;
  responseText = "";
  url = "";
  open(_method: string, url: string) {
    this.url = url;
  }
  setRequestHeader() {}
  send() {
    Upload.all.push(this);
  }
  sent(part: number) {
    this.upload.onprogress!({ lengthComputable: true, loaded: part, total: 1 });
  }
  answer(status: number, body: unknown) {
    this.status = status;
    this.responseText = JSON.stringify(body);
    this.onload!();
  }
}

const step = (capability: string, state: string, fraction: number | null = null) => ({ id: capability, capability, module: null, why: "", state, progress: fraction === null ? null : { phase: capability, fraction, detail: null } });
const recording = (file: string, steps: ReturnType<typeof step>[]) => ({ path: `e2e-show/${file}`, folder: "e2e-show", file, kind: "video", seconds: 42, width: 320, height: 180, size: 10, voice: true, transcript: { state: "none" }, prep: { recipe: "default", steps }, linked: null, missing: false, ref: `refs/library/e2e-show/${file}`, thumbnail: null, addedAt: "2026-12-23T00:00:00.000Z" });
const done = [step("words", "done"), step("speakers", "done")];

async function open() {
  Upload.all = [];
  vi.stubGlobal("XMLHttpRequest", Upload);
  // Both are changed by the test as the engine would: the stub reads them at each request.
  const library = { folders: [] as { name: string; project: string; recordings: ReturnType<typeof recording>[] }[] };
  const projects = { projects: answers["/api/projects-list"].projects.map((p) => (p.name === "e2e-show" ? { ...p, folders: [] as { name: string; recordings: number }[], picks: [] } : p)) };
  const none = { exports: [], total: 0 };
  // A show with nothing in it: no clips, no exports, no runs.
  page = await openStudio(
    { "/api/compositions/e2e-cut/cuts": { ...answers["/api/compositions/e2e-cut/cuts"], ranges: [] }, ...Object.fromEntries(["limit=500", "limit=500&lineage=true", "state=done&limit=500", "limit=30"].map((q) => [`/api/exports?${q}`, none])), "/api/workflow-runs?project=e2e-show": [], "/api/library": library, "/api/projects-list": projects, "/api/library/folders/e2e-show/project": {}, "/api/library/pick-files": { window: false, added: [], refused: [] } },
    "#/:compositions?project=e2e-show&tab=footage",
  );
  const came = (file: string, steps: ReturnType<typeof step>[], others: ReturnType<typeof recording>[] = []) => {
    const recordings = [...others, recording(file, steps)];
    library.folders = [{ name: "e2e-show", project: "e2e-show", recordings }];
    projects.projects.find((p) => p.name === "e2e-show")!.folders = [{ name: "e2e-show", recordings: recordings.length }];
    return recordings.at(-1)!;
  };
  const host = page.host;
  const card = (name: string) => [...host.querySelectorAll("ul[aria-label=Videos] > li")].find((li) => li.textContent!.includes(name));
  const button = (word: string) => [...host.querySelectorAll("button")].find((b) => b.textContent!.trim() === word);
  await page.until(() => button("Choose files")?.disabled === false, "Choose files");
  return { ...page, came, card, button };
}

const drop = (files: File[]) =>
  act(async () => {
    const event = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", { value: { types: ["Files"], files } });
    window.dispatchEvent(event);
  });
const video = (name: string, size?: number) => {
  const file = new File(["video"], name, { type: "video/mp4" });
  if (size) Object.defineProperty(file, "size", { value: size });
  return file;
};
const bar = (li: Element | undefined) => li?.querySelector("[role=progressbar]")?.getAttribute("aria-valuenow");

describe("videos dropped on a project", () => {
  it("shows a card with its own progress for each of two files, then Ready", async () => {
    const { host, until, came, card, button } = await open();
    // With nothing in it, adding is the next step: Choose files is the page's one main button, once every list the step is worked out from is read.
    const main = () => [...host.querySelectorAll("[data-variant=default]")].map((b) => b.textContent);
    await until(() => main().length > 0, "the main button");
    expect(main()).toEqual(["Choose files"]);
    expect(button("Add a whole folder")).toBeDefined();

    await drop([video("set-1.mp4"), video("set-2.mp4")]);
    await until(() => Upload.all.length === 1, "the first upload");
    expect(Upload.all[0]!.url).toBe("/api/library/recordings?folder=e2e-show&name=set-1.mp4");
    await act(async () => Upload.all[0]!.sent(0.4));
    expect(card("set-1.mp4")!.textContent).toContain("Copying it in");
    expect(bar(card("set-1.mp4"))).toBe("40");
    expect(card("set-2.mp4")!.textContent).toContain("Waiting its turn");
    expect(bar(card("set-2.mp4"))).toBe("0");

    // In, and being prepared.
    const first = came("set-1.mp4", [step("words", "done"), step("speakers", "running", 0.5)]);
    await act(async () => Upload.all[0]!.answer(201, first));
    await until(() => card("set-1.mp4")?.textContent!.includes("Finding who is talking"), "set-1 being prepared");
    expect(bar(card("set-1.mp4"))).toBe("75");

    await until(() => Upload.all.length === 2, "the second upload");
    await act(async () => Upload.all[1]!.sent(0.5));
    expect(bar(card("set-2.mp4"))).toBe("50");
    const second = came("set-2.mp4", done, [recording("set-1.mp4", done)]);
    await act(async () => Upload.all[1]!.answer(201, second));

    await until(() => card("set-1.mp4")?.textContent!.includes("Ready") && card("set-2.mp4")?.textContent!.includes("Ready"), "both Ready");
    expect(host.querySelectorAll("ul[aria-label=Videos] [role=progressbar]")).toHaveLength(0);
    // One card each, and the drop area.
    expect(host.querySelectorAll("ul[aria-label=Videos] > li")).toHaveLength(3);
    expect(card("set-1.mp4")!.textContent).toContain("0:42");
  });

  it("says the size before copying more than 2 GB, and copies nothing when told no", async () => {
    const { until } = await open();
    await drop([video("long.mp4", 3 * 1024 ** 3)]);
    const asked = await until(() => document.querySelector("[role=alertdialog]"), "the question");
    expect(asked.textContent).toContain("3 GB");
    await act(async () => [...asked.querySelectorAll("button")].find((b) => b.textContent === "Cancel")!.click());
    await until(() => !document.querySelector("[role=alertdialog]"), "the question gone");
    expect(Upload.all).toHaveLength(0);
  });

  it("keeps a card that says why a file didn't go in, and copies the next one", async () => {
    const { until, card } = await open();
    await drop([video("broken.mp4"), video("next.mp4")]);
    await until(() => Upload.all.length === 1, "the first upload");
    await act(async () => Upload.all[0]!.answer(400, { error: "bad_request", message: "broken.mp4 has no picture." }));
    await until(() => card("broken.mp4")?.textContent!.includes("has no picture"), "why");
    await until(() => Upload.all.length === 2, "the next upload");
    await act(async () => Upload.all[1]!.answer(400, { error: "bad_request", message: "next.mp4 has no picture." }));
    for (const name of ["broken.mp4", "next.mp4"]) {
      await act(async () => (await until(() => document.querySelector<HTMLButtonElement>(`[aria-label="Dismiss ${name}"]`), "Dismiss")).click());
    }
    expect(card("broken.mp4")).toBeUndefined();
  });

  it("falls back to the browser's picker where no file window can open", async () => {
    const { host, until, button } = await open();
    const picker = host.querySelector<HTMLInputElement>("input[type=file]")!;
    const opened = vi.spyOn(picker, "click");
    await act(async () => button("Choose files")!.click());
    await until(() => host.textContent!.includes("No file window can open here"), "why the browser's picker");
    expect(opened).toHaveBeenCalledTimes(1);
  });
});

describe("a card's words", () => {
  it("files a project's videos in a folder of its own, never another project's", () => {
    expect(projectFolder("Big Show", [])).toBe("big-show");
    expect(projectFolder("Big Show", [{ name: "big-show", project: "Big Show" }])).toBe("big-show");
    expect(projectFolder("Big Show", [{ name: "big-show", project: "Other" }, { name: "big-show-2", project: null }])).toBe("big-show-3");
  });

  it("reads a recording as the engine answered it", () => {
    expect(cardState(answers["/api/library"].folders[0]!.recordings[0] as never)).toEqual({ is: "ready", word: "Ready" });
  });

  it("waits its turn before any step runs, and says Ready, or what is wrong", () => {
    const at = (steps: ReturnType<typeof step>[]) => cardState(recording("a.mp4", steps) as never);
    expect(at([step("words", "queued")])).toEqual({ bar: { label: "Waiting its turn", value: 0 } });
    expect(at(done)).toEqual({ is: "ready", word: "Ready" });
    expect(at([step("words", "failed")])).toEqual({ is: "failed", word: "A step failed" });
  });
});
