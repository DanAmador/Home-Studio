import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import type { Experiment } from "@homestudio/contract";
import type { Mark } from "@homestudio/contract/api";
import { ProducerFiles } from "../src/producer-files";
import { Store, StoreError } from "../src/store";
import { makeStore, mark } from "./fixtures";

let root: string;
let files: ProducerFiles;
/** HomeStudio commits nothing in its store: no repo is made there. */
const uncommitted = () => expect(existsSync(path.join(root, ".git"))).toBe(false);
const reviewFile = () => path.join(root, "producers", "arcade", "review.json");

beforeEach(async () => {
  root = await makeStore();
  files = new ProducerFiles(new Store(root));
});

describe("review flags", () => {
  it("are none before anything is saved, and reading them doesn't create the store", async () => {
    expect(await files.review("arcade")).toEqual({});
    expect(existsSync(root)).toBe(false);
  });

  it("are kept in the store's review.json, sorted by shot, with nothing committed", async () => {
    await files.setReview("arcade", "cover-untried/a-home-run", "kept");
    await files.setReview("arcade", "alpha", "dropped");

    expect(await files.review("arcade")).toEqual({ "cover-untried/a-home-run": "kept", alpha: "dropped" });
    expect(await readFile(reviewFile(), "utf8")).toBe('{\n  "alpha": "dropped",\n  "cover-untried/a-home-run": "kept"\n}\n');
    uncommitted();
  });

  it("drop a shot from the file when it goes back to new: a new shot isn't written down", async () => {
    await files.setReview("arcade", "alpha", "kept");
    await files.setReview("arcade", "beta", "dropped");
    await files.setReview("arcade", "alpha", "new");

    expect(await files.review("arcade")).toEqual({ beta: "dropped" });
    expect(JSON.parse(await readFile(reviewFile(), "utf8"))).toEqual({ beta: "dropped" });
  });

  it("all land when set at once", async () => {
    const shots = ["a", "b", "c", "d", "e"];
    await Promise.all(shots.map((shot, i) => files.setReview("arcade", shot, i % 2 ? "dropped" : "kept")));
    expect(await files.review("arcade")).toEqual({ a: "kept", b: "dropped", c: "kept", d: "dropped", e: "kept" });
  });

  it("are kept apart for each producer", async () => {
    await files.setReview("arcade", "alpha", "kept");
    expect(await files.review("other")).toEqual({});
  });

  it("read as none from a file that isn't JSON, which setReview refuses to overwrite", async () => {
    await files.setReview("arcade", "alpha", "kept");
    await writeFile(reviewFile(), "{ not json");

    expect(await files.review("arcade")).toEqual({});
    await expect(files.setReview("arcade", "beta", "kept")).rejects.toBeInstanceOf(StoreError);
    expect(await readFile(reviewFile(), "utf8")).toBe("{ not json");
  });

  it("keep only what is a shot's kept or dropped: anything else in the file is read as new", async () => {
    await files.setReview("arcade", "alpha", "kept");
    await writeFile(reviewFile(), JSON.stringify({ alpha: "kept", beta: "new", gamma: "maybe", delta: 3, epsilon: "dropped" }));
    expect(await files.review("arcade")).toEqual({ alpha: "kept", epsilon: "dropped" });

    await writeFile(reviewFile(), "[1, 2]");
    expect(await files.review("arcade")).toEqual({});
  });
});

describe("marks", () => {
  const marksFile = (shot: string) => path.join(root, "producers", "arcade", "marks", ...`${shot}.json`.split("/"));
  const zoom = mark() as Mark;
  const note = mark({ id: "m2", kind: "note", pin: { type: "event", event: "hit:fat#2", before: 0, after: 0 }, text: "Cut here" }) as Mark;

  it("are none before anything is saved, and reading them doesn't create the store", async () => {
    expect(await files.marks("arcade", "alpha")).toEqual([]);
    expect(existsSync(root)).toBe(false);
  });

  it("are kept one file per shot under marks/, a shot of an experiment in its experiment's folder, with nothing committed", async () => {
    await files.saveMarks("arcade", "cover-untried/a-home-run", [zoom, note]);
    await files.saveMarks("arcade", "alpha", [note]);

    expect(await files.marks("arcade", "cover-untried/a-home-run")).toEqual([zoom, note]);
    expect(await files.marks("arcade", "alpha")).toEqual([note]);
    expect(JSON.parse(await readFile(marksFile("cover-untried/a-home-run"), "utf8"))).toEqual({ marks: [zoom, note] });
    expect(await readFile(marksFile("alpha"), "utf8")).toMatch(/^\{\n  "marks": \[\n/);
    uncommitted();
  });

  it("replace what was there, and land in the order they were saved", async () => {
    await Promise.all([files.saveMarks("arcade", "alpha", [zoom]), files.saveMarks("arcade", "alpha", [zoom, note]), files.saveMarks("arcade", "alpha", [])]);
    expect(await files.marks("arcade", "alpha")).toEqual([]);
    expect(JSON.parse(await readFile(marksFile("alpha"), "utf8"))).toEqual({ marks: [] });
  });

  it("refuse to read or overwrite a file that isn't marks", async () => {
    await files.saveMarks("arcade", "alpha", [zoom]);
    for (const text of ["{ not json", "[1, 2]", JSON.stringify({ marks: [{ id: "x" }] })]) {
      await writeFile(marksFile("alpha"), text);
      await expect(files.marks("arcade", "alpha"), text).rejects.toBeInstanceOf(StoreError);
      await expect(files.saveMarks("arcade", "alpha", [note]), text).rejects.toBeInstanceOf(StoreError);
      expect(await readFile(marksFile("alpha"), "utf8")).toBe(text);
    }
  });
});

describe("marks on the case (ADR 0004)", () => {
  const caseFile = (experiment: string, kase: string) => path.join(root, "producers", "arcade", "case-marks", experiment, `${kase}.json`);
  const shotFileOf = (shot: string) => path.join(root, "producers", "arcade", "marks", ...`${shot}.json`.split("/"));
  const onFrame = mark({ id: "f1", pin: { type: "frame", frame: 3 } }) as Mark;
  const onRange = mark({ id: "r1", kind: "highlight", pin: { type: "range", from: 2, to: 9 } }) as Mark;
  const onAction = mark({ id: "e1", kind: "caption", pin: { type: "event", event: "action:Click step 3#1", before: 2, after: 20 }, text: "Pick a step" }) as Mark;
  const onBeat = mark({ id: "e2", kind: "zoom", pin: { type: "event", event: "beat:open#1", before: 0, after: 30 } }) as Mark;
  /** The case `loose/a`: filmed as `loose/a`, then again as `loose/a-2` (newest first). `alpha` is a shot of no case. */
  const shotsOfA = ["loose/a-2", "loose/a"];
  const caseOf = async (_producer: string, shot: string) => (shotsOfA.includes(shot) ? { case: { experiment: "loose", case: "a" }, shots: shotsOfA } : null);
  let cased: ProducerFiles;
  beforeEach(() => {
    cased = new ProducerFiles(new Store(root), caseOf);
  });

  it("keeps a mark pinned to an event with the case, so a newer shot of the case shows it; frame and range pins stay with their shot", async () => {
    await cased.saveMarks("arcade", "loose/a", [onFrame, onAction, onRange, onBeat]);

    expect(JSON.parse(await readFile(caseFile("loose", "a"), "utf8"))).toEqual({ marks: [onAction, onBeat] });
    expect(JSON.parse(await readFile(shotFileOf("loose/a"), "utf8"))).toEqual({ marks: [onFrame, onRange] });
    expect(await cased.marks("arcade", "loose/a")).toEqual([onFrame, onRange, onAction, onBeat]);
    expect(await cased.marks("arcade", "loose/a-2")).toEqual([onAction, onBeat]);
    uncommitted();
  });

  it("lets the newer shot change or take out a mark of the case, for every shot of it", async () => {
    await cased.saveMarks("arcade", "loose/a", [onFrame, onAction, onBeat]);
    await cased.saveMarks("arcade", "loose/a-2", [{ ...onAction, text: "Pick the third step" }]);

    expect(await cased.marks("arcade", "loose/a")).toEqual([onFrame, { ...onAction, text: "Pick the third step" }]);
    expect(await cased.marks("arcade", "loose/a-2")).toEqual([{ ...onAction, text: "Pick the third step" }]);
  });

  it("reads marks saved per shot before in place: each shot of the case shows its own, then the others' event marks, and no file is written", async () => {
    // As the store held them before marks moved to the case: every mark in its shot's file.
    await files.saveMarks("arcade", "loose/a", [onAction, onFrame]);
    await files.saveMarks("arcade", "loose/a-2", [onBeat, onRange]);
    const written = () => Promise.all(["loose/a", "loose/a-2"].map((shot) => readFile(shotFileOf(shot), "utf8")));
    const before = await written();

    expect(await cased.marks("arcade", "loose/a")).toEqual([onAction, onFrame, onBeat]);
    expect(await cased.marks("arcade", "loose/a-2")).toEqual([onBeat, onRange, onAction]);
    expect(existsSync(caseFile("loose", "a"))).toBe(false);
    expect(await written()).toEqual(before);
  });

  it("moves those event marks to the case on the first save, so none is lost and each shot keeps its frame pins", async () => {
    await files.saveMarks("arcade", "loose/a", [onAction, onFrame]);
    await files.saveMarks("arcade", "loose/a-2", [onBeat, onRange]);

    await cased.saveMarks("arcade", "loose/a-2", await cased.marks("arcade", "loose/a-2"));

    expect(JSON.parse(await readFile(caseFile("loose", "a"), "utf8"))).toEqual({ marks: [onBeat, onAction] });
    expect(await cased.marks("arcade", "loose/a")).toEqual([onFrame, onBeat, onAction]);
    expect(await cased.marks("arcade", "loose/a-2")).toEqual([onRange, onBeat, onAction]);
  });

  it("keeps every mark of a shot of no case in the shot's own file, as before", async () => {
    await cased.saveMarks("arcade", "alpha", [onFrame, onAction]);
    expect(JSON.parse(await readFile(shotFileOf("alpha"), "utf8"))).toEqual({ marks: [onFrame, onAction] });
    expect(await cased.marks("arcade", "alpha")).toEqual([onFrame, onAction]);
  });

  it("refuses to read or overwrite a case's file that isn't marks", async () => {
    await cased.saveMarks("arcade", "loose/a", [onAction]);
    await writeFile(caseFile("loose", "a"), "{ not json");
    await expect(cased.marks("arcade", "loose/a-2")).rejects.toBeInstanceOf(StoreError);
    await expect(cased.saveMarks("arcade", "loose/a-2", [onBeat])).rejects.toBeInstanceOf(StoreError);
    expect(await readFile(caseFile("loose", "a"), "utf8")).toBe("{ not json");
  });

  describe("pinned to an action", () => {
    const batteryKey = "action:select-part:part:Battery#1";
    const play = { do: "click", who: "button:play", words: "Click Play" };
    /** `loose/a` was filmed when the part read as its key (a provider's verb, a hyphen in its name and a colon in its who); `loose/a-2` reads it "Select Battery". `loose/a-0` was filmed before actions had keys (its data track names them by words), when the app called it "Pick the battery". */
    const actionsOf = async (_producer: string, shot: string) =>
      ({
        "loose/a": { keyed: true, actions: [{ do: "select-part", who: "part:Battery", words: "Select part Battery" }, play] },
        "loose/a-2": { keyed: true, actions: [play, { do: "select-part", who: "part:Battery", words: "Select Battery" }] },
        "loose/a-0": { keyed: false, actions: [{ do: "select-part", who: "part:Battery", words: "Pick the battery" }] },
      })[shot] ?? null;
    const shots = ["loose/a-2", "loose/a", "loose/a-0"];
    let byCase: ProducerFiles;
    beforeEach(() => {
      byCase = new ProducerFiles(new Store(root), async (_p, shot) => (shots.includes(shot) ? { case: { experiment: "loose", case: "a" }, shots } : null), actionsOf);
    });
    const on = (event: string) => mark({ id: "d", kind: "zoom", pin: { type: "event", event, before: 0, after: 30 } }) as Mark;
    const pinsOn = async (shot: string) => (await byCase.marks("arcade", shot)).map((m) => (m.pin.type === "event" ? m.pin.event : null));

    it("lands a mark pinned by its verb and who on a refilm whose words changed, and on a shot filmed before by that shot's words", async () => {
      await byCase.saveMarks("arcade", "loose/a", [on(batteryKey)]);
      expect(await pinsOn("loose/a")).toEqual([batteryKey]);
      expect(await pinsOn("loose/a-2")).toEqual([batteryKey]);
      expect(await pinsOn("loose/a-0")).toEqual(["action:Pick the battery#1"]);
    });

    it("reads a mark pinned by an action's words before, on any film of the case, through the film whose words it named", async () => {
      await byCase.saveMarks("arcade", "loose/a", [on("action:Select part Battery#1"), { ...on("action:Click Play#1"), id: "p" }]);
      expect(await pinsOn("loose/a")).toEqual([batteryKey, "action:click:button:play#1"]);
      expect(await pinsOn("loose/a-2")).toEqual([batteryKey, "action:click:button:play#1"]);
      expect(await pinsOn("loose/a-0")).toEqual(["action:Pick the battery#1", "action:Click Play#1"]);
    });
  });

  it("says which case a shot's event marks belong to", async () => {
    expect(await cased.caseOf("arcade", "loose/a-2")).toEqual({ experiment: "loose", case: "a" });
    expect(await cased.caseOf("arcade", "alpha")).toBeNull();
  });
});

describe("experiment definitions", () => {
  const coverProof: Experiment = {
    recipe: "cover",
    cases: [
      { name: "a-home-run", set: { fatDrop: 12 } },
      { name: "b-volatile-bat", set: {} },
    ],
  };

  it("are saved under the producer's experiments, with nothing committed", async () => {
    await files.saveExperiment("arcade", "cover-proof", coverProof);

    const file = path.join(root, "producers", "arcade", "experiments", "cover-proof.json");
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual(coverProof);
    uncommitted();
    expect(await files.experiments("arcade")).toEqual(new Map([["cover-proof", coverProof]]));
  });

  it("are none before anything is saved, and reading them doesn't create the store", async () => {
    expect(await files.experiments("arcade")).toEqual(new Map());
    expect(existsSync(root)).toBe(false);
  });

  it("skip a file that isn't JSON, one the schema refuses and one whose name can't name a shot", async () => {
    await files.saveExperiment("arcade", "cover-proof", coverProof);
    const dir = path.join(root, "producers", "arcade", "experiments");
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "broken.json"), "{ not json");
    await writeFile(path.join(dir, "no-cases-or-axes.json"), JSON.stringify({ recipe: "cover" }));
    await writeFile(path.join(dir, "Not Ok.json"), JSON.stringify(coverProof));
    await writeFile(path.join(dir, "notes.txt"), "hello");

    expect([...(await files.experiments("arcade")).keys()]).toEqual(["cover-proof"]);
  });

  it("make up the context a producer's shots are read with", async () => {
    await files.saveExperiment("arcade", "cover-proof", coverProof);
    await files.setReview("arcade", "alpha", "kept");
    expect(await files.context("arcade")).toEqual({
      review: { alpha: "kept" },
      experiments: new Map([["cover-proof", coverProof]]),
    });
  });
});
