import { describe, expect, it } from "vitest";
import { filmRefOf, footageTags, framedFootage, producerShotOf } from "../src/compositions/footage-src";

describe("a producer's shot in a src", () => {
  it("reads the producer, the shot and the file, and nothing that isn't a producer's shot", () => {
    expect(producerShotOf("refs/shots/arcade/playtest/r1-d-re/clip.mp4")).toEqual({ producer: "arcade", shot: "playtest/r1-d-re", file: "clip.mp4" });
    expect(producerShotOf("refs/shots/arcade/playtest-ui/ui%20x/still.png")).toEqual({ producer: "arcade", shot: "playtest-ui/ui x", file: "still.png" });
    expect(producerShotOf("shots/r1/clip.mp4")).toBeNull();
    expect(producerShotOf("refs/shots/arcade/clip.mp4")).toBeNull();
    expect(producerShotOf("refs/composition/x/shots/a/data.js")).toBeNull();
  });

  it("lists a scene's footage tags in order, a still's too, and skips anything else", () => {
    const html = `<video id="a" class="clip" src="refs/shots/t/exp/a/clip.mp4" data-start="1"></video>
      <img id="ui" src="refs/shots/t/ui/one/still.png">
      <video src="shots/x/clip.mp4"></video><img src="logo.png">`;
    expect(footageTags(html).map((t) => [t.index, t.tag, t.producer, t.shot, t.attrs.id])).toEqual([
      [0, "video", "t", "exp/a", "a"],
      [1, "img", "t", "ui/one", "ui"],
    ]);
  });
});

describe("the film a src names", () => {
  it("is a producer's shot or a library recording, and nothing else", () => {
    expect(filmRefOf("refs/shots/arcade/playtest/r1-d-re/clip.mp4")).toEqual({ kind: "shot", producer: "arcade", shot: "playtest/r1-d-re" });
    expect(filmRefOf("refs/library/sets/Night%20Owls+1.mp4")).toEqual({ kind: "recording", recording: "sets/Night Owls+1.mp4" });
    expect(filmRefOf("refs/library/sets/.meta/set.mp4.regions.json")).toBeNull();
    expect(filmRefOf("refs/library/.meta/set.mp4")).toBeNull();
    expect(filmRefOf("refs/library/sets/deeper/set.mp4")).toBeNull();
    expect(filmRefOf("refs/library/set.mp4")).toBeNull();
    expect(filmRefOf("refs/composition/x/shots/a/data.js")).toBeNull();
    expect(filmRefOf("library/sets/set.mp4")).toBeNull();
    expect(filmRefOf("refs/library/sets/%E0%A4%A")).toBeNull();
  });

  it("lists a scene's footage with a film in order, shots and recordings both, where footageTags keeps to the shots", () => {
    const html = `<video id="a" src="refs/shots/t/exp/a/clip.mp4"></video>
      <video id="rec" src="refs/library/sets/one.mp4" data-media-start="4"></video>
      <img id="still" src="refs/library/sets/two.png"><img src="logo.png">`;
    expect(framedFootage(html).map((f) => [f.index, f.tag, f.film, f.attrs.id])).toEqual([
      [0, "video", { kind: "shot", producer: "t", shot: "exp/a" }, "a"],
      [1, "video", { kind: "recording", recording: "sets/one.mp4" }, "rec"],
      [2, "img", { kind: "recording", recording: "sets/two.png" }, "still"],
    ]);
    expect(footageTags(html).map((t) => t.attrs.id)).toEqual(["a"]);
  });
});
