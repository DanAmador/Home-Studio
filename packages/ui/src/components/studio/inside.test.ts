import { describe, expect, it } from "vitest";
import { fileUrl, innerScene, type Level } from "./inside";

const level = (over: Partial<Level>): Level => ({ id: "a", label: "A", from: 0, to: 9, src: "a.html", inner: [], ...over });

describe("innerScene", () => {
  it("is null at the top level", () => {
    expect(innerScene([])).toBeNull();
  });

  it("is the innermost level gone into", () => {
    const got = innerScene([level({ id: "outerScene", src: "outer.html" }), level({ id: "innerScene", src: "inner.html", from: 2, to: 5 })]);
    expect(got).toEqual({ id: "innerScene", src: "inner.html", from: 2, to: 5 });
  });

  it("skips a holding scene, which has no file of its own to edit", () => {
    const got = innerScene([level({ id: "leaf", src: "leaf.html" }), level({ id: "group", src: "", holding: true })]);
    expect(got).toEqual({ id: "leaf", src: "leaf.html", from: 0, to: 9 });
  });

  it("is null when every level is a holding scene", () => {
    expect(innerScene([level({ id: "group", src: "", holding: true })])).toBeNull();
  });
});

describe("fileUrl", () => {
  it("puts a scene's file beside the composition's index", () => {
    expect(fileUrl({ src: "/api/compositions/zz/files/index.html" }, "compositions/inner.html")).toBe("/api/compositions/zz/files/compositions/inner.html");
  });

  it("takes a leading slash or dot off the path", () => {
    expect(fileUrl({ src: "/api/compositions/zz/files/index.html" }, "./compositions/a.html")).toBe("/api/compositions/zz/files/compositions/a.html");
  });
});
