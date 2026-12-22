import { describe, expect, it } from "vitest";
import { passFiles, passShot, viewFor, withPasses } from "../src/compositions/passes";

describe("withPasses", () => {
  const scene = [
    '<video id="v" src="shots/shape/clip.mp4" data-start="0"></video>',
    '<script src=".hyper/shots/shape.js"></script>',
    '<video src="shots/shape-2/clip.mp4"></video>',
    '<img src="shots/forge/still.png">',
  ].join("\n");

  it("plays a shot's pass in the format: its clip and its data", () => {
    const out = withPasses(scene, ["shape"], "9x16");
    expect(out).toContain('src="shots/shape/9x16.mp4"');
    expect(out).toContain('src=".hyper/shots/9x16/shape.js"');
  });

  it("leaves the shots that have no pass, even one whose name starts the same", () => {
    const out = withPasses(scene, ["shape"], "9x16");
    expect(out).toContain('src="shots/shape-2/clip.mp4"');
    expect(out).toContain('src="shots/forge/still.png"');
  });

  it("swaps a still and a HomeStudio slot's data too", () => {
    expect(withPasses('<img src="shots/forge/still.png">', ["forge"], "1x1")).toBe('<img src="shots/forge/1x1.png">');
    expect(withPasses('<script src="shots/a/data.js"></script>', ["a"], "9x16")).toBe('<script src="shots/a/9x16.data.js"></script>');
  });

  it("puts the pass's files beside the film's", () => {
    expect(passFiles("cover-intro", "9x16")).toEqual({ clip: "shots/cover-intro/9x16.mp4", still: "shots/cover-intro/9x16.png", data: ".hyper/shots/9x16/cover-intro.js", slotData: "shots/cover-intro/9x16.data.js" });
  });
});

describe("viewFor", () => {
  it("names the view by the format's shape, at 4K on its long side", () => {
    expect(viewFor({ width: 1080, height: 1920 })).toEqual({ name: "tall", size: "2160x3840" });
    expect(viewFor({ width: 1080, height: 1080 })).toEqual({ name: "square", size: "1920x1920" });
    expect(viewFor({ width: 1920, height: 1080 })).toEqual({ name: "wide", size: "3840x2160" });
    expect(viewFor({ width: 1080, height: 1350 })).toEqual({ name: "tall", size: "3072x3840" });
  });
});

describe("passShot", () => {
  it("lands beside the case's own shot, apart from its takes (-2, -3)", () => {
    expect(passShot("concept-cover", "cover-intro", "tall")).toBe("concept-cover/cover-intro-in-tall");
  });
});
