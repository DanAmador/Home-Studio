import { describe, expect, it } from "vitest";
import { bySuit, suitsKind } from "./suits";

describe("suitsKind and bySuit (611)", () => {
  it("shows everything outside a project and anything that names no kind", () => {
    expect(suitsKind({ id: "check-joke" }, undefined)).toBe(true);
    expect(suitsKind({ id: "cut-bits" }, "tutorial")).toBe(true);
  });
  it("keeps the joke steps and the comedy presets out of a tutorial or trailer project, in a show", () => {
    expect(suitsKind({ id: "check-joke" }, "tutorial")).toBe(false);
    expect(suitsKind({ id: "comedy-show" }, "trailer")).toBe(false);
    expect(suitsKind({ id: "check-joke" }, "show")).toBe(true);
  });
  it("lets a thing's own kinds win over the table", () => {
    expect(suitsKind({ id: "check-joke", kinds: ["trailer"] }, "trailer")).toBe(true);
    expect(suitsKind({ id: "anything", kinds: ["show"] }, "tutorial")).toBe(false);
  });
  it("splits into suited and other, in order", () => {
    const rows = [{ id: "a" }, { id: "check-joke" }, { id: "b" }, { id: "more-clips" }];
    const { suited, other } = bySuit(rows, "tutorial");
    expect(suited.map((r) => r.id)).toEqual(["a", "b"]);
    expect(other.map((r) => r.id)).toEqual(["check-joke", "more-clips"]);
  });
});
