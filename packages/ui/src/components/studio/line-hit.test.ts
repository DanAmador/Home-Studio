import { describe, expect, it } from "vitest";
import type { CompositionLine } from "@homestudio/contract/api";
import { lineAtBoxes } from "./line-hit";

const line = (id: string): CompositionLine => ({ src: "compositions/title.html", id, element: null, label: id, kind: "text", text: { en: id }, missing: [] });

describe("lineAtBoxes", () => {
  const title = { line: line("title"), left: 100, top: 100, width: 800, height: 200 };
  const sub = { line: line("sub"), left: 300, top: 150, width: 200, height: 50 };
  it("finds the line whose box holds the point", () => {
    expect(lineAtBoxes([title, sub], 120, 120)?.id).toBe("title");
    expect(lineAtBoxes([title, sub], 50, 50)).toBeNull();
  });
  it("takes the smallest box where two overlap", () => {
    expect(lineAtBoxes([title, sub], 350, 170)?.id).toBe("sub");
  });
});
