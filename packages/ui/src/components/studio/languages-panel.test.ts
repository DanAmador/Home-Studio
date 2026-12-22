import { describe, expect, it } from "vitest";
import { languageName, slotOfSrc } from "./languages-panel";

describe("languages panel helpers", () => {
  it("finds a line's scene slot from its file", () => {
    expect(slotOfSrc("compositions/title.html")).toBe("title");
    expect(slotOfSrc("index.html")).toBeNull();
  });
  it("names a language in English", () => {
    expect(languageName("es")).toBe("Spanish");
  });
});
