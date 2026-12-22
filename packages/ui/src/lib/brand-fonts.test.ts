import { describe, expect, it } from "vitest";
import { fontStack, googleFontsHref } from "./brand-fonts";

describe("a brand kit's fonts in the studio", () => {
  it("are asked of Google Fonts by name, each once, with spaces as the API writes them", () => {
    expect(googleFontsHref(["Bebas Neue", "Inter", "Bebas Neue"])).toBe("/api/fonts.css?family=Bebas+Neue&family=Inter");
    expect(googleFontsHref([" Archivo Black ", undefined])).toBe("/api/fonts.css?family=Archivo+Black");
    // A name is a name, never more of the URL.
    expect(googleFontsHref(["A&B"])).toBe("/api/fonts.css?family=A%26B");
    expect(googleFontsHref([undefined, "  "])).toBeNull();
  });

  it("fall back to the studio's own sans", () => {
    expect(fontStack("Bebas Neue")).toBe('"Bebas Neue", ui-sans-serif, system-ui, sans-serif');
  });
});
