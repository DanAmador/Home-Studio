import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FORMATS, LANGUAGES } from "./format";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

describe("the one formats and languages lists", () => {
  it("keeps every format and language once", () => {
    expect(new Set(FORMATS.map((f) => f.id)).size).toBe(FORMATS.length);
    expect(new Set(LANGUAGES).size).toBe(LANGUAGES.length);
  });
  it("is what the Export dialog, project sheet and Add a format pick read: no copy of either list", () => {
    expect(read("../components/studio/project-panels.tsx")).toContain("SHAPES = FORMATS");
    expect(read("../components/studio/project-panels.tsx")).not.toMatch(/id: "4x5"/);
    expect(read("../components/studio/about-panel.tsx")).not.toMatch(/"pt", "nl"/);
    expect(read("../components/studio/languages-panel.tsx")).not.toMatch(/"pt", "it"/);
  });
});
