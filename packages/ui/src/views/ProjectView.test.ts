import { describe, expect, it } from "vitest";
import type { CompositionSummary, Workflow } from "@homestudio/contract/api";
import { editOf, emptyLine, footageCount, notYetIn, pickName, projectNext, projectRecordingInputs, projectWorkflowOf } from "./ProjectView";
import { clipNamesOf, formatClipList, runClipsHref } from "@/components/workflows/RunPanel";

const madeBy = { by: "person" as const, at: "2026-11-08T13:00:00Z" };

describe("the project page's footage", () => {
  it("counts its folders' files and its picks", () => {
    expect(footageCount({ folders: [{ name: "mic", recordings: 8 }], picks: [{ kind: "recording", recording: "a/x.mp4", madeBy }, { kind: "shot", producer: "arcade", shot: "cover", madeBy }] })).toBe(10);
    expect(footageCount({ folders: [{ name: "a", recordings: 1 }, { name: "b", recordings: 2 }], picks: [] })).toBe(3);
    expect(footageCount({ folders: [], picks: [] })).toBe(0);
  });

  it("names a recording by its path and a shot by its producer and id", () => {
    expect(pickName({ kind: "recording", recording: "mic/set.mp4" })).toBe("mic/set.mp4");
    expect(pickName({ kind: "shot", producer: "arcade", shot: "exp/case" })).toBe("arcade/exp/case");
  });

  it("offers only what is not in the project yet: not its folders' recordings, not its picks", () => {
    const p = { folders: [{ name: "held", recordings: 1 }], picks: [{ kind: "recording" as const, recording: "loose/a.mp4", madeBy }, { kind: "shot" as const, producer: "arcade", shot: "cover", madeBy }] };
    const folders = [
      { name: "held", recordings: [{ path: "held/h.mp4" }] },
      { name: "loose", recordings: [{ path: "loose/a.mp4" }, { path: "loose/b.mp4" }] },
    ] as never;
    const shots = [{ producer: "arcade", id: "cover" }, { producer: "arcade", id: "jump" }];
    expect(notYetIn(p, folders, shots).map(pickName)).toEqual(["loose/b.mp4", "arcade/jump"]);
  });
});

describe("projectNext", () => {
  const base = { recordings: 2, preparing: 0, unprepared: 0, proposed: 0, approved: 0, exports: 0, runId: "run-1" };

  it("asks to add footage when the project has no recordings", () => {
    expect(projectNext({ ...base, recordings: 0 }, "panel")).toEqual({
      key: "footage",
      word: "Add videos",
      href: "#/:compositions?project=panel&tab=footage",
    });
  });

  it("offers Find clips while recordings are still being prepared: the workflow prepares what it needs", () => {
    expect(projectNext({ ...base, preparing: 2 }, "panel").key).toBe("find");
    expect(projectNext({ ...base, unprepared: 1 }, "panel").key).toBe("find");
  });

  it("clips waiting or kept come before missing footage", () => {
    expect(projectNext({ ...base, recordings: 0, proposed: 68 }, "panel").word).toBe("Review 68 clips");
    expect(projectNext({ ...base, recordings: 0, approved: 1 }, "panel").word).toBe("Export 1 clip");
    // Kept, and exported by its run: nothing to ask for, and no search for clips it has.
    expect(projectNext({ ...base, approved: 0, exporting: 1 }, "panel").word).toBe("Open exports");
  });

  it("offers Find clips once footage is ready and no cuts exist yet", () => {
    expect(projectNext(base, "panel")).toEqual({
      key: "find",
      word: "Find clips",
      href: "#/:compositions?project=panel&tab=footage",
    });
  });

  it("opens the Clips tab when proposed clips wait for review", () => {
    expect(projectNext({ ...base, proposed: 12 }, "panel")).toEqual({
      key: "review",
      word: "Review 12 clips",
      href: "#/:compositions?project=panel&tab=cuts",
    });
    expect(projectNext({ ...base, proposed: 1, runId: null }, "panel")).toEqual({
      key: "review",
      word: "Review 1 clip",
      href: "#/:compositions?project=panel&tab=cuts",
    });
  });

  it("prompts to export approved clips in the Clips tab when none remain proposed", () => {
    expect(projectNext({ ...base, approved: 4 }, "panel")).toEqual({
      key: "export",
      word: "Export 4 clips",
      href: "#/:compositions?project=panel&tab=cuts",
    });
    expect(projectNext({ ...base, approved: 4, runId: null }, "panel")).toEqual({
      key: "export",
      word: "Export 4 clips",
      href: "#/:compositions?project=panel&tab=cuts",
    });
  });

  it("opens exports when cuts are exported and none wait for review or export", () => {
    expect(projectNext({ ...base, exports: 3 }, "panel")).toEqual({
      key: "done",
      word: "Open 3 exports",
      href: "#/:compositions?project=panel&tab=exports",
    });
    expect(projectNext({ ...base, exports: 1 }, "panel")).toEqual({
      key: "done",
      word: "Open 1 export",
      href: "#/:compositions?project=panel&tab=exports",
    });
  });
});

describe("an empty project tab names its next step", () => {
  it("says what to do on each tab", () => {
    expect(emptyLine("footage", "Set")).toMatch(/Add videos/);
    expect(emptyLine("runs", "Set")).toBe("No runs yet: Find clips at the top of Set starts one.");
    expect(emptyLine("exports", "Set")).toMatch(/review your clips.*export/i);
    expect(emptyLine("cuts", "Set")).toMatch(/Find clips/);
    expect(emptyLine("compositions", "Set")).toMatch(/New composition/);
  });
});

describe("projectWorkflowOf and projectRecordingInputs (580)", () => {
  const wf = (id: string, name: string, defaultPreset?: string): Workflow => ({ id, name, nodes: [], ...(defaultPreset ? { defaultPreset } : {}) });
  const workflows = [wf("custom-1", "My clip flow"), wf("find-moments", "Find clips", "stand-up")];

  it("falls back to id find-moments and its default preset when the project has no workflow", () => {
    expect(projectWorkflowOf(workflows, undefined)).toEqual({ workflow: workflows[1], preset: "stand-up" });
    expect(projectWorkflowOf(workflows, { id: "deleted-wf" })).toEqual({ workflow: workflows[1], preset: "stand-up" });
  });

  it("uses the project's chosen workflow and preset when present", () => {
    expect(projectWorkflowOf(workflows, { id: "custom-1" })).toEqual({ workflow: workflows[0], preset: undefined });
    expect(projectWorkflowOf(workflows, { id: "find-moments", preset: "talk" })).toEqual({ workflow: workflows[1], preset: "talk" });
  });

  it("pre-fills recording inputs across all project folders and picks", () => {
    expect(projectRecordingInputs({ recording: "recording" }, [])).toBeUndefined();
    expect(projectRecordingInputs({ recording: "recording", cast: "text" }, ["gig/a.mp4"])).toEqual({
      recording: { kind: "recording", id: "gig/a.mp4" },
    });
    expect(projectRecordingInputs({ recording: "recording" }, ["gig/a.mp4", "picks/b.mp4"])).toEqual({
      recording: [
        { kind: "recording", id: "gig/a.mp4" },
        { kind: "recording", id: "picks/b.mp4" },
      ],
    });
  });
});

describe("projectNext by kind", () => {
  const t = { recordings: 0, preparing: 0, unprepared: 0, proposed: 0, approved: 0, exports: 0, runId: null, shots: 0, unfilmed: 0, producer: "devlogs", compositions: 0, posted: null };

  it("a show with no cuts still says Find clips; Panel's clips say Review and open the Clips tab", () => {
    expect(projectNext({ ...t, recordings: 2 }, "panel", "show").key).toBe("find");
    expect(projectNext({ ...t, recordings: 2, proposed: 3, runId: "r" }, "panel", "show")).toEqual({
      key: "review",
      word: "Review 3 clips",
      href: "#/:compositions?project=panel&tab=cuts",
    });
  });

  it("everything exported and nothing posted says Upload; once posted it opens the exports", () => {
    const done = { ...t, recordings: 2, exports: 2, posted: 0 };
    expect(projectNext(done, "panel", "show")).toEqual({ key: "post", word: "Upload 2 clips", href: "#/:compositions?project=panel&tab=exports" });
    expect(projectNext({ ...done, posted: 1 }, "panel", "show").key).toBe("done");
    expect(projectNext({ ...t, compositions: 1, exports: 1, posted: 0 }, "mw", "trailer").key).toBe("post");
  });

  it.each(["trailer", "blank"] as const)("a %s starts with its videos, then its edit", (kind) => {
    expect(projectNext(t, "mw", kind).word).toBe("Add videos");
    expect(projectNext({ ...t, recordings: 2 }, "mw", kind)).toMatchObject({ key: "edit", word: "Start editing" });
    // A producer's shots are something to edit too.
    expect(projectNext({ ...t, footage: 1 }, "mw", kind).word).toBe("Start editing");
    expect(projectNext({ ...t, edit: "holiday" }, "mw", kind)).toMatchObject({ key: "edit", word: "Continue editing" });
    expect(projectNext({ ...t, recordings: 2, edit: "holiday", proposed: 1 }, "mw", kind).key).toBe("review");
  });

  it("Continue editing opens the newest edit of the project, never a cut, a copy, or a show's own recording", () => {
    const c = (name: string, updatedAt: string, more: object = {}) => ({ name, project: "mw", updatedAt, ...more }) as unknown as CompositionSummary;
    const all = [c("old", "2026-12-01"), c("new", "2026-12-03"), c("cut", "2026-12-04", { cut: {} }), c("copy", "2026-12-05", { role: "copy" }), c("night", "2026-12-06", { role: "show" }), c("other", "2026-12-07", { project: "x" })];
    expect(editOf("mw", "show", all)?.name).toBe("new");
    expect(editOf("mw", "blank", all)?.name).toBe("night");
    expect(editOf("none", "blank", all)).toBeUndefined();
  });
});

describe("RunPanel Continue clip naming and Clips tab link (760)", () => {
  it("names the clips a parked review approves", () => {
    const items = [
      { inputs: { cut: { kind: "cut" as const, id: "cut-1", data: { source: "show-a", name: "Opening joke" } } } },
      { inputs: { cut: { kind: "cut" as const, id: "cut-2", data: { source: "show-a", name: "Crowd work" } } } },
    ];
    expect(clipNamesOf(items)).toEqual(["Opening joke", "Crowd work"]);
    expect(formatClipList(["A", "B", "C"])).toBe("A, B, C");
    expect(formatClipList(["A", "B", "C", "D", "E"])).toBe("A, B, C +2 more");
  });

  it("links a run's Continue to the project's Clips tab", () => {
    expect(runClipsHref({ id: "r1", project: "Panel" }, [], { cut: "cut-1" })).toBe("#/:compositions?project=Panel&tab=cuts&cut=cut-1&run=r1");
    expect(
      runClipsHref(
        { id: "r1", items: [{ inputs: { cut: { kind: "cut", id: "c1", data: { source: "show-a" } } }, outputs: {} }] },
        [{ name: "show-a", project: "Panel" } as never],
      ),
    ).toBe("#/:compositions?project=Panel&tab=cuts&run=r1");
  });
});
