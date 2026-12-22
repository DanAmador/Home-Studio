import { describe, expect, it } from "vitest";
import type { ParameterSpec } from "@homestudio/contract";
import { isCamText } from "./cam-look";

const spec = (type: ParameterSpec["type"]): ParameterSpec => ({ name: "cam", about: "", type } as ParameterSpec);

describe("which text parameter gets a Look at picker", () => {
  it("is one whose producer declares the camera step shape, with its look field", () => {
    expect(isCamText(spec({ kind: "text", markup: "t:who/back/up/bearing/blend/look, joined with +." }))).toBe(true);
  });

  it("is not the same parameter from a producer too old to have a look", () => {
    expect(isCamText(spec({ kind: "text", markup: "t:who/back/up/bearing/blend, joined with +." }))).toBe(false);
  });

  it("is no other text parameter, declared or plain", () => {
    expect(isCamText(spec({ kind: "text", markup: "t:speed, joined with +." }))).toBe(false);
    expect(isCamText(spec({ kind: "text" }))).toBe(false);
    expect(isCamText(spec({ kind: "number" }))).toBe(false);
  });
});
