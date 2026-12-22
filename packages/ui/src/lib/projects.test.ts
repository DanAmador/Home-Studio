import { describe, expect, it } from "vitest";
import type { CompositionSummary, ProjectSummary } from "@homestudio/contract/api";
import { byProject, folderProjectName, fromWords, projectLines, projectNames, projectsOfRecording, projectsOfShot, readableFolderTitle } from "./projects";
import { LOOSE, parseHash, projectHref, projectsHref } from "./route";

const c = (name: string, project: string | null, updatedAt: string, projectFrom?: CompositionSummary["projectFrom"]): CompositionSummary => ({ name, title: name, about: "", width: 1920, height: 1080, seconds: 5, shots: 1, producers: [], project, ...(projectFrom ? { projectFrom } : {}), updatedAt, role: "film" });

describe("projects on the page (gig-stress-test 347)", () => {
  it("groups the compositions by project, the newest change first, Loose last, each group newest first", () => {
    const groups = byProject([c("a", "gig", "2026-10-30"), c("b", null, "2026-11-01"), c("d", "sets", "2026-10-31"), c("e", "gig", "2026-11-01")]);
    expect(groups.map((g) => [g.project, g.list.map((x) => x.name)])).toEqual([
      ["gig", ["e", "a"]],
      ["sets", ["d"]],
      [null, ["b"]],
    ]);
  });

  it("offers every project named, A to Z, once, never Loose", () => {
    expect(projectNames([c("a", "sets", ""), c("b", null, ""), c("d", "Gig", ""), c("e", "sets", "")], ["new", null])).toEqual(["Gig", "new", "sets"]);
  });

  it("says what put a composition in its project", () => {
    expect([fromWords(c("a", "x", "", "meta")), fromWords(c("a", "x", "", "folder")), fromWords(c("a", "x", "", "producer")), fromWords(c("a", null, ""))]).toEqual(["moved here", "by its footage’s folder", "by its producer", "in no project"]);
  });

  it("writes a card's counts and footage", () => {
    const p: ProjectSummary = { name: "gig", compositions: ["a", "b"], cuts: 1, folders: [{ name: "mic", recordings: 8 }], producers: ["arcade"], from: ["folder"], picks: [], lastRender: null, updatedAt: null };
    expect(projectLines(p, (id) => id.toUpperCase())).toEqual({ counts: "2 compositions · 1 cut", footage: "folder mic · 8 files · producer ARCADE" });
    expect(projectLines({ ...p, name: null, cuts: 0, compositions: ["a"], folders: [], producers: [] })).toEqual({ counts: "1 composition", footage: "no folder, no producer" });
  });

  it("reads `#/:projects` as the Projects page, and a project's link as the Compositions page held to it, Loose as `:loose`", () => {
    expect(parseHash(projectsHref)).toEqual({ producer: null, page: "projects", params: new URLSearchParams() });
    expect(parseHash(projectHref("Open Mic Monday"))).toMatchObject({ page: "compositions" });
    expect(parseHash(projectHref("Open Mic Monday")).params.get("project")).toBe("Open Mic Monday");
    expect(parseHash(projectHref(null)).params.get("project")).toBe(LOOSE);
  });
});

describe("the Library's project links", () => {
  const P = (name: string | null, folders: string[], picks: ProjectSummary["picks"] = []) => ({ name, compositions: [], cuts: 0, folders: folders.map((f) => ({ name: f, recordings: 1 })), producers: [], from: [], lastRender: null, updatedAt: null, picks }) as ProjectSummary;
  const made = { by: "owner" } as never;
  const list = [P("mic", ["a"]), P("panel", [], [{ kind: "recording", recording: "a/x.m4a", madeBy: made }, { kind: "shot", producer: "u", shot: "cover", madeBy: made }]), P(null, [])];
  it("a recording shows only the projects that picked it, not its folder's own", () => expect(projectsOfRecording(list, "a/x.m4a")).toEqual(["panel"]));
  it("a shot is in the projects that picked it", () => expect(projectsOfShot(list, "u", "cover")).toEqual(["panel"]));
  it("a folder shows its project only when it differs from its name", () => {
    expect(folderProjectName({ name: "a", project: "a" })).toBeNull();
    expect(folderProjectName({ name: "a", project: "mic" })).toBe("mic");
  });
  it("prefills a readable project title from a folder path", () => {
    expect(readableFolderTitle("/Volumes/Sets/panel-2025-11-15/")).toBe("Panel 2025-11-15");
    expect(readableFolderTitle("/Users/you/Movies/open_mic_monday")).toBe("Open mic monday");
    expect(readableFolderTitle("")).toBe("");
  });
});
