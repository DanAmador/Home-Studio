import { describe, expect, it } from "vitest";
import { placesFor, shapeOf } from "../src/hyperframes-apply";

/**
 * What a snippet with no markup of its own needs the owner to put on an element (HomeStudio#142). The fixtures are
 * cut down from the registry's own files (HyperFrames 0.8.106), keeping the parts that decide it: the note, the lookups
 * and what the script makes itself.
 */
const SOFT_BLUR_IN = `<!--
  Soft Blur In - web-native motion primitive.
  1. Add class="hf-soft-blur-in" to the element you want to reveal.
-->
<style>
  .hf-soft-blur-in { opacity: 0; filter: blur(18px); }
</style>
<script>
  (function () {
    document.documentElement.style.setProperty("--hf-soft-blur-distance", "28px");
  })();
</script>
<!--
  Timeline integration:

  tl.to(".hf-soft-blur-in", { opacity: 1, y: 0, filter: "blur(0px)", duration: 0.7, ease: "power2.out" }, startTime);
-->`;

/** Its note tweens the letters its script wraps; what it asks of the owner is the class its script looks up. */
const BOTTOM_UP_LETTERS = `<!-- Add class="hf-bottom-up-letters" to a plain text element. -->
<style>.hf-bottom-up-letters-char { display: inline-block; opacity: 0; }</style>
<script>
  (function () {
    document.querySelectorAll(".hf-bottom-up-letters").forEach((el) => {
      const span = document.createElement("span");
      span.className = "hf-bottom-up-letters-char";
      el.appendChild(span);
    });
  })();
</script>
<!--
  Timeline integration:

  tl.to(".hf-bottom-up-letters-char", { opacity: 1, y: 0, stagger: 0.025 }, startTime);
-->`;

/** Two classes: the grid is tweened, the cards are only looked up. */
const PARALLAX_ZOOM = `<!-- Wrap your card grid with class="parallax-zoom-grid"; mark each card with class="parallax-zoom-card". -->
<style>.parallax-zoom-grid { --pz-progress: 0; }</style>
<script>
  (function () {
    const grids = document.querySelectorAll('.parallax-zoom-grid');
    grids.forEach((grid) => Array.from(grid.querySelectorAll(".parallax-zoom-card")).forEach(() => {}));
  })();
</script>
<!--
  Timeline integration:

  tl.fromTo(
    ".parallax-zoom-grid",
    { "--pz-progress": 0 },
    { "--pz-progress": 1, duration: 1.2 },
    startTime,
  );
-->`;

/** A lookup for a class the script itself creates is not something to put on an element. */
const SHIMMER_SWEEP = `<!-- Wrap your text element with class="shimmer-sweep-target". -->
<style>.shimmer-sweep-target { position: relative; } .shimmer-sweep-target .shimmer-mask { position: absolute; }</style>
<script>
  (function () {
    document.querySelectorAll(".shimmer-sweep-target").forEach((el) => {
      if (!el.querySelector(".shimmer-mask")) {
        const mask = document.createElement("div");
        mask.className = "shimmer-mask";
        el.appendChild(mask);
      }
    });
  })();
</script>
<!--
  Timeline integration:

  tl.fromTo(".shimmer-sweep-target", { x: 0 }, { x: 100, duration: 1 }, startTime);
-->`;

const places = (html: string) => {
  const shape = shapeOf(html);
  if (shape.kind !== "snippet") throw new Error("a snippet");
  return shape.places;
};

describe("what a snippet with no markup needs put on an element", () => {
  it("names the class its written calls tween", () => {
    expect(places(SOFT_BLUR_IN)).toEqual([".hf-soft-blur-in"]);
  });

  it("names the class its script looks up and not the letters it wraps itself", () => {
    expect(places(BOTTOM_UP_LETTERS)).toEqual([".hf-bottom-up-letters"]);
  });

  it("names the grid it tweens and the cards it looks up, once each, in the order it meets them", () => {
    expect(places(PARALLAX_ZOOM)).toEqual([".parallax-zoom-grid", ".parallax-zoom-card"]);
  });

  it("leaves out an element the script makes inside the one it asks for", () => {
    expect(places(SHIMMER_SWEEP)).toEqual([".shimmer-sweep-target"]);
  });

  it("names an id as an id", () => {
    expect(places(`<style>#hero { opacity: 0 }</style>\n<!--\n  Timeline integration:\n  tl.to('#hero', { opacity: 1 }, startTime);\n-->`)).toEqual(["#hero"]);
  });

  it("gives nothing for a snippet that brings its own markup", () => {
    expect(places(`<div class="own"></div>\n<style>.own { opacity: 0 }</style>\n<!--\n  Timeline integration:\n  tl.to('.own', { opacity: 1 }, startTime);\n-->`)).toEqual([]);
  });

  it("gives nothing when its note was not written, since a program names its targets in ways this does not follow", () => {
    const html = `<style>.x { opacity: 0 }</style>\n<script>window.attach = function () {};</script>\n<!--\n  Timeline integration:\n  attach("#cw-headline", tl, { at: 0.3 });\n-->`;
    const shape = shapeOf(html);
    expect(shape).toMatchObject({ kind: "snippet", calls: [], places: [] });
  });

  it("gives nothing when any call aims at something other than one class or id", () => {
    for (const target of ["[\".a\", \".b\"]", "\".a .b\"", "\".a, .b\"", "\".a.b\"", "sel", "\"[data-x]\""]) {
      expect(placesFor("", ["<script></script>"], [`tl.to(${target}, { x: 1 }, startTime);`]), target).toEqual([]);
    }
  });

  it("gives nothing when one of several calls aims at something it cannot name, rather than naming the others", () => {
    expect(placesFor("", [], ["tl.to('.a', { x: 1 }, startTime);\ntl.to(list, { x: 1 }, startTime);"])).toEqual([]);
  });

  it("gives nothing when the script looks something up that is not one class or id", () => {
    const script = `<script>document.querySelectorAll("." + name); document.querySelectorAll("[data-x]");</script>`;
    expect(placesFor("", [script], ["tl.to('.a', { x: 1 }, startTime);"])).toEqual([]);
    expect(placesFor("", [`<script>root.querySelector(target);</script>`], ["tl.to('.a', { x: 1 }, startTime);"])).toEqual([]);
  });

  it("follows chained calls and calls on gsap", () => {
    expect(placesFor("", [], ["tl.set('.a', { x: 0 }, startTime)\n  .to('.a', { x: 5 }, startTime + 1)\n  .to('.b', { x: 5 }, startTime + 1);"])).toEqual([".a", ".b"]);
  });

  it("treats every name the script makes as made: classList.add, setAttribute and markup in a string", () => {
    const script = `<script>
      el.classList.add("added", 'also');
      el.setAttribute("class", "attr-made other");
      el.innerHTML = '<i class="inner"></i><b id="boldly"></b>';
    </script>`;
    const calls = [".added", ".also", ".attr-made", ".other", ".inner", "#boldly", ".kept"].map((s) => `tl.to('${s}', { x: 1 }, startTime);`);
    expect(placesFor("", [script], [calls.join("\n")])).toEqual([".kept"]);
  });
});

describe("a component whose file was not read", () => {
  it("is refused as an empty file and not called a comment", () => {
    expect(() => shapeOf("")).toThrow("empty, or is not where HyperFrames' add put it");
    expect(() => shapeOf("  \n")).toThrow("nothing was applied");
  });

  it("is a snippet with no markup, no note and a style when it is only that, the shape texture-mask-text has", () => {
    const shape = shapeOf(`<!--\n  Texture Mask Text - add class="hf-texture-text hf-texture-{name}" to any text element.\n-->\n<style>\n  .hf-texture-text { color: #fff; }\n  .hf-texture-lava { mask-image: url("/assets/texture-mask-text/masks/lava.png"); }\n</style>\n`);
    expect(shape).toMatchObject({ kind: "snippet", markup: "", wiring: [], calls: [], places: [] });
    if (shape.kind === "snippet") expect(shape.styles).toHaveLength(1);
  });
});
