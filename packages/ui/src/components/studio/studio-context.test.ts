import { describe, expect, it } from "vitest";
import { isSimpleShow } from "./studio-context";

describe("isSimpleShow", () => {
  it("is a show, a cut in no project, and a project nobody chose a kind for", () => {
    expect(isSimpleShow(true, { kind: "show" })).toBe(true);
    expect(isSimpleShow(true, undefined)).toBe(true);
    expect(isSimpleShow(true, { kind: "blank", kindGuessed: true })).toBe(true);
  });
  it("is never a kind somebody chose, a producer's films, or the owner's configuration", () => {
    expect(isSimpleShow(true, { kind: "blank" })).toBe(false);
    expect(isSimpleShow(true, { kind: "trailer" })).toBe(false);
    expect(isSimpleShow(true, { kind: "tutorial", kindGuessed: true })).toBe(false);
    expect(isSimpleShow(false, { kind: "show" })).toBe(false);
  });
});
