import { describe, expect, it } from "vitest";
import type { CompositionDetail } from "@homestudio/contract/api";
import { cutChip } from "./composition-helpers";

const cut = (source: string, kind: "composition" | "recording") => ({ source: { source, kind, from: 0, to: 1 }, unit: null }) as CompositionDetail["cut"];

describe("cutChip", () => {
  it("is nothing on a composition that is not a cut", () => expect(cutChip(undefined, [])).toBeNull());
  it("names a recording's show, not its file path", () => {
    const c = cutChip(cut("panel-2025-11-15/en-2025-11-15.mp4", "recording"), []);
    expect(c?.label).toBe("Clip of panel-2025-11-15");
    expect(c?.label).not.toContain(".mp4");
    expect(c?.href).toContain("/cuts");
  });
  it("uses the source composition's title", () => expect(cutChip(cut("panel", "composition"), [{ name: "panel", title: "Panel live" }])?.label).toBe("Clip of Panel live"));
});
