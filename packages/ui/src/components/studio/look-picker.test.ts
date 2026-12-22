import { describe, expect, it } from "vitest";
import { brandId, lookOrigin, lookSaid, lookTitle } from "./look-picker";

describe("lookTitle", () => {
  it("is the composition's title", () => expect(lookTitle({ name: "set-1", title: "The dentist bit" })).toBe("The dentist bit"));
  it("is empty when the title is only the name, or there is none", () => {
    expect(lookTitle({ name: "set-1", title: "set-1" })).toBe("");
    expect(lookTitle({ name: "set-1", title: "" })).toBe("");
  });
});

describe("lookSaid", () => {
  const brand = { id: "night-owls", name: "Night Owls" };
  const cards = { title: "look-title", end: "look-end" };
  it("names every part put on", () => expect(lookSaid({ brand, ...cards, captions: true, tag: "look-tag" })).toBe("Night Owls look on: title card, captions, tag, end card"));
  it("leaves out captions and a tag it didn't put on", () => expect(lookSaid({ brand, ...cards, captions: false, tag: null })).toBe("Night Owls look on: title card, end card"));
  it("leaves out the cards when there are none", () => expect(lookSaid({ brand, title: null, end: null, captions: true, tag: "look-tag" })).toBe("Night Owls look on: captions, tag"));
});

describe("brandId (352: the Brand form names a new kit's file)", () => {
  it("is the name in lowercase letters, digits and single dashes", () => {
    expect(brandId("Night Owls")).toBe("night-owls");
    expect(brandId("  Night Owls!! Live  ")).toBe("night-owls-live");
    expect(brandId("Café Größe")).toBe("cafe-gro-e");
    expect(brandId("!!!")).toBe("");
  });
});

describe("lookOrigin (618: producer default look label and per-composition override)", () => {
  const producers = [{ id: "acme", name: "Acme", brand: "acme-kit" }];
  it("labels a composition wearing its producer's look as from <Producer name>", () => {
    expect(lookOrigin({ brand: "acme-kit", brandFrom: "acme" }, producers)).toEqual({
      brand: "acme-kit",
      fromProducer: "Acme",
    });
  });
  it("clears the producer attribution when a per-composition look overrides it", () => {
    expect(lookOrigin({ brand: "night-owls" }, producers)).toEqual({
      brand: "night-owls",
      fromProducer: null,
    });
  });
  it("falls back to producer's configured brand when an unbranded composition belongs to it", () => {
    expect(lookOrigin({ producer: "acme" }, producers)).toEqual({
      brand: "acme-kit",
      fromProducer: "Acme",
    });
  });
});
