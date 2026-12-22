import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const UI_SRC = resolve(__dirname, "..");

function read(relPath: string): string {
  return readFileSync(resolve(UI_SRC, relPath), "utf-8");
}

describe("Ticket 557: One word for each thing on every screen", () => {
  it("QUALITY in project-panels maps draft to Draft and looks/delivery to Final", () => {
    const text = read("components/studio/project-panels.tsx");
    expect(text).toContain('QUALITY: Record<RenderQuality, string> = { draft: "Draft", looks: "Final", delivery: "Final" }');
  });

  it("ProjectsView uses export instead of render in empty states", () => {
    const text = read("views/ProjectsView.tsx");
    expect(text).not.toContain("no render yet");
    expect(text).not.toContain("last render");
    expect(text).not.toContain("not rendered yet");
    // The card says its export once (3542651): "last export …" or "not exported yet"; the picture's own "no export yet" went then.
    expect(text).toContain("last export");
    expect(text).toContain("not exported yet");
  });

  it("ExportsControls shows Draft and Final and does not mention range in export again title", () => {
    const text = read("views/ExportsControls.tsx");
    expect(text).not.toContain('"Looks"');
    expect(text).not.toContain('"Delivery"');
    expect(text).not.toContain("format and range again");
    expect(text).toContain("format and cut again");
  });

  it("project-panels uses Exporting phase and does not tell user to mark a range", () => {
    const text = read("components/studio/project-panels.tsx");
    expect(text).not.toContain('"Mark a range on the timeline with I and O"');
    expect(text).toContain('"Mark a cut on the timeline with I and O"');
    expect(text).not.toContain('job.progress?.phase ?? "Rendering"');
  });

  it("cuts-lane uses Exporting and does not use range or promoted on screen", () => {
    const text = read("components/studio/cuts-lane.tsx");
    expect(text).not.toContain('"Mark a range first');
    expect(text).not.toContain("Rendering ${range.name}");
    expect(text).not.toContain("Rendering ${promotedCut.title}");
    expect(text).not.toContain("Add the range marked");
    expect(text).not.toContain("mark a range on the ruler");
    expect(text).not.toContain("Promoted to its own composition");
    expect(text).toContain("Exporting ${range.name}");
    expect(text).toContain("Exporting ${promotedCut.title}");
    expect(text).toContain("Detached copy");
  });

  it("track-bands says Make a cut instead of Make a short", () => {
    const text = read("components/studio/track-bands.tsx");
    expect(text).not.toContain('"Make a short of it…"');
    expect(text).not.toContain("Make a short of “");
    expect(text).not.toContain('"Make the short"');
    expect(text).toContain('"Make a cut of it…"');
    expect(text).toContain("Make a cut of “");
    expect(text).toContain('"Make the cut"');
  });

  it("PickedRange says Detached copy and cut instead of promoted or unit", () => {
    const text = read("components/cuts/PickedRange.tsx");
    expect(text).not.toContain("Promoted → open");
    expect(text).not.toContain('"a unit a run dropped"');
    expect(text).toContain("Detached copy → open");
    expect(text).toContain('"a cut a run dropped"');
  });

  it("SourceTimeline does not tell user to cut unit", () => {
    const text = read("components/cuts/SourceTimeline.tsx");
    expect(text).not.toContain("Cut this unit as a kept one is cut");
    expect(text).toContain("Cut this as a kept cut");
  });

  it("ExportsView displays mapped quality and no raw quality word", () => {
    const text = read("views/ExportsView.tsx");
    expect(text).not.toContain("<Fact label=\"Quality\">{e.quality}</Fact>");
    expect(text).toContain("<Fact label=\"Quality\">{QUALITY[e.quality] ?? e.quality}</Fact>");
  });
});
