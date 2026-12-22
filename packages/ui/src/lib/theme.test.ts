import { describe, expect, it } from "vitest";
import { applyTheme, type ThemeDocument } from "./theme";

/** Just enough of a document: a head of links and the root element's classes and scheme. */
function fakeDocument(): ThemeDocument & { links: { rel: string; href: string }[]; classes: Set<string>; scheme: string } {
  const links: { rel: string; href: string; remove: () => void }[] = [];
  const classes = new Set(["dark"]);
  const doc = {
    links,
    classes,
    scheme: "",
    createElement: () => {
      const link = { rel: "", href: "", remove: () => links.splice(links.indexOf(link), 1) };
      return link;
    },
    head: { append: (link: (typeof links)[number]) => void links.push(link) },
    documentElement: {
      classList: { contains: (c: string) => classes.has(c), toggle: (c: string, on: boolean) => void (on ? classes.add(c) : classes.delete(c)) },
      style: {
        get colorScheme() {
          return doc.scheme;
        },
        set colorScheme(v: string) {
          doc.scheme = v;
        },
      },
    },
  };
  return doc as never;
}

describe("applyTheme", () => {
  it("loads a producer's CSS and its scheme while it's open, and takes both away on leaving", () => {
    const doc = fakeDocument();
    const leave = applyTheme(doc, { css: "/api/producers/acme/theme/theme.css", logo: null, scheme: "light" });
    expect(doc.links.map((l) => [l.rel, l.href])).toEqual([["stylesheet", "/api/producers/acme/theme/theme.css"]]);
    expect([doc.classes.has("dark"), doc.scheme]).toEqual([false, "light"]);
    leave();
    expect(doc.links).toEqual([]);
    expect([doc.classes.has("dark"), doc.scheme]).toEqual([true, ""]);
  });

  it("leaves HomeStudio's own look alone for a producer without a theme", () => {
    const doc = fakeDocument();
    applyTheme(doc, null)();
    expect([doc.links.length, doc.classes.has("dark"), doc.scheme]).toEqual([0, true, ""]);
  });
});
