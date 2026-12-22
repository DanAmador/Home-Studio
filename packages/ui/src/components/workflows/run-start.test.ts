import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";

const SRC = resolve(__dirname, "../..");
const read = (rel: string) => readFileSync(resolve(SRC, rel), "utf-8");
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f) ? [relative(SRC, p).split(sep).join("/")] : [];
  });

describe("One Workflows page (499, 580): every place that starts a run uses RunSheet or docked RunForm", () => {
  it("the places that pick a workflow to run open the one Run picker, which opens RunSheet", () => {
    for (const f of ["views/LibraryView.tsx", "views/RunsView.tsx", "components/studio/project-panels.tsx", "components/workflows/RunOnComposition.tsx"]) {
      const text = read(f);
      expect(text, f).toMatch(/<RunStart\b/);
      expect(text, f).not.toMatch(/<RunSheet\b/);
      expect(text, f).not.toMatch(/<RunDialog\b/);
    }
    expect(read("components/workflows/RunStart.tsx")).toMatch(/<RunSheet\b/);
  });

  it("RunSheet is opened directly only where the workflow is already known, and WorkflowEditor docks RunForm", () => {
    const direct = files(SRC).filter((f) => /<RunSheet\b/.test(read(f))).sort();
    expect(direct).toEqual(["components/studio/recordings-tab.tsx", "components/workflows/RunStart.tsx", "views/ProjectView.tsx"]);
    expect(files(SRC).filter((f) => /<RunDialog\b/.test(read(f)))).toEqual([]);
    expect(read("components/workflows/WorkflowEditor.tsx")).toMatch(/<RunForm\b/);
  });

  it("the graph, All runs and a run's page sit in the one page's shell with the workflow list", () => {
    for (const f of ["views/WorkflowsView.tsx", "views/RunsView.tsx", "views/RunView.tsx"]) expect(read(f), f).toMatch(/<WorkflowsShell\b/);
  });
});
