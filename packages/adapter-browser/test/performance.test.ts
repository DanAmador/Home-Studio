import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { absorbs, fromPerformance, locatorWords, perform, play, readGestures, take, verbWords, wordsOf, type EventHook, type FoldHook, type Gesture, type Performance, type PerformedTarget } from "../src/performance";

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = (name: string) => JSON.parse(readFileSync(path.join(here, "fixtures/performances", `${name}.recording.json`), "utf8")) as Performance;

describe("a performance shaped like explorer-tour", () => {
  const tour = fromPerformance(fixture("tour"));

  it("is one clip, paced the house way: each click 18 frames of move and 12 after, each pause before it less the move and held 0.3 to 3 s, t local to the clip", () => {
    expect(tour.clips).toEqual([
      {
        name: "item-details",
        schedule: [
          // 4000 − 2000 − 600 ms = 1.4 s held, then the click.
          { t: 1.4, who: "testid:data-testid,details", do: "click", hold: 1 },
          // 1 s of click, then 6200 − 4080 − 600 = 1520 ms, 46 frames.
          { t: 3.933, who: "testid:data-testid,history-tab", do: "click", hold: 1 },
          // A moment is no pointer gesture: the whole 1590 ms pause, 48 frames.
          { t: 6.533, who: "history", do: "moment" },
        ],
      },
    ]);
    expect(tour.stage).toEqual([]);
    expect(tour.setups).toEqual([]);
  });

  it("writes a who the producer's way when its key says, else kind:value", () => {
    const keyed = fromPerformance(fixture("tour"), { key: (t) => (t.kind === "testid" ? `testid:${String(t.args.value)}` : undefined) });
    expect(keyed.clips[0]!.schedule.map((a) => a.who)).toEqual(["testid:details", "testid:history-tab", "history"]);
  });

  it("says what it's about, and offers its schedule and its data as parameters with those defaults", () => {
    expect(tour.about).toBe("An item's details, from its list.");
    expect(tour.parameters.map((p) => [p.name, p.type, p.default === tour.clips[0]!.schedule || p.default])).toEqual([
      ["item-details", { kind: "values", name: "webAction" }, true],
      ["sample", { kind: "text" }, "kettle"],
    ]);
    expect(tour.valueTypes.map((t) => t.name)).toEqual(["webAction", "point"]);
  });
});

describe("gestures", () => {
  const mods = (m: Partial<Record<"ctrl" | "meta" | "alt" | "shift", boolean>> = {}) => ({ ctrl: false, meta: false, alt: false, shift: false, ...m });
  const target = (kind: string, args: Record<string, unknown>, box: [number, number, number, number]) => ({ kind, args, box, at: [0.5, 0.5] as [number, number] });
  const press = (t: number, x: number, y: number, on: ReturnType<typeof target>, button: "left" | "right" = "left") => ({ type: "down" as const, t, x, y, button, mods: mods(), target: on });
  const field = target("field", { name: "note" }, [80, 90, 200, 30]);
  const row = target("row", { n: 3 }, [400, 280, 300, 40]);
  const performance: Performance = {
    version: 1,
    video: "gestures",
    viewport: { width: 1280, height: 720 },
    events: [
      press(1000, 100, 100, field),
      { type: "up", t: 1050, x: 100, y: 100 },
      { type: "key", t: 1560, key: "h", mods: mods(), editable: true },
      { type: "key", t: 1600, key: "i", mods: mods(), editable: true },
      { type: "key", t: 1700, key: "Enter", mods: mods(), editable: true },
      { type: "key", t: 1800, key: "a", mods: mods({ ctrl: true }), editable: true },
      press(3000, 500, 300, row, "right"),
      { type: "up", t: 3010, x: 500, y: 300 },
      press(3200, 500, 300, row),
      { type: "up", t: 3210, x: 500, y: 300 },
      press(3400, 501, 300, row),
      { type: "up", t: 3420, x: 501, y: 300 },
      press(5000, 900, 500, target("point", { x: 0.703, y: 0.694 }, [0, 0, 1280, 720])),
      { type: "move", t: 5050, x: 905, y: 500 },
      { type: "move", t: 5100, x: 950, y: 505 },
      { type: "move", t: 5200, x: 1000, y: 510 },
      { type: "move", t: 5400, x: 1000, y: 600 },
      { type: "up", t: 5500, x: 1000, y: 600 },
      press(6000, 200, 200, target("canvas", { x: 0.25, y: 0.5 }, [100, 100, 400, 200])),
      { type: "wheel", t: 6003 },
      { type: "up", t: 6005, x: 200, y: 200 },
      { type: "view", t: 6050 },
      { type: "moment", t: 6100, name: "end" },
    ],
  };

  it("are clicks, typing, presses, a right click, a double click, a drag along its simplified path and a click on a point; with no clip marker, the whole performance is clip-1", () => {
    const [clip, ...more] = fromPerformance(performance).clips;
    expect(more).toEqual([]);
    expect(clip!.name).toBe("clip-1");
    expect(clip!.schedule).toEqual([
      { t: 0, who: "field:note", do: "click", hold: 1 },
      // Keys go to what was clicked last; typed characters run together, two frames each.
      { t: 1.5, who: "field:note", do: "type", text: "hi", hold: 0.133 },
      { t: 1.633, who: "field:note", do: "press", key: "Enter", hold: 0.2 },
      { t: 1.833, who: "field:note", do: "press", key: "Control+a", hold: 0.2 },
      { t: 2.633, who: "row:3", do: "right-click", hold: 1 },
      { t: 3.633, who: "row:3", do: "double-click", hold: 1 },
      // A 500 ms drag takes the house's least, 18 frames, after the 18-frame move to its press.
      { t: 5.6, who: "here:0.703,0.694", do: "drag", path: [{ x: 900, y: 500 }, { x: 1000, y: 510 }, { x: 1000, y: 600 }], hold: 1.2 },
      { t: 6.8, who: "at:0.25,0.5", do: "click", hold: 1 },
      { t: 7.8, who: "end", do: "moment" },
    ]);
  });

  it("keeps a long drag's path to at most 8 points", () => {
    const wiggle = Array.from({ length: 40 }, (_, i) => ({ type: "move" as const, t: 101 + i, x: 100 + i * 10, y: 100 + (i % 2) * 40 }));
    const [clip] = fromPerformance({ version: 1, video: "w", events: [press(100, 100, 100, row), ...wiggle, { type: "up", t: 200, x: 500, y: 100 }] }).clips;
    const path = clip!.schedule[0]!.path!;
    expect(path.length).toBeLessThanOrEqual(8);
    expect(path[0]).toEqual({ x: 100, y: 100 });
    expect(path.at(-1)).toEqual({ x: 500, y: 100 });
  });

  it("takes its pacing as overridable defaults", () => {
    const tour = fromPerformance(fixture("tour"), { pacing: { move: 6, click: 4, hold: [3, 30] } });
    expect(tour.clips[0]!.schedule.map((a) => [a.t, a.hold])).toEqual([
      [1, 0.333],
      [2.333, 0.333],
      [3.667, undefined],
    ]);
  });
});

describe("a performance shaped like steps-demo", () => {
  const steps = fromPerformance(fixture("steps"));

  it("cuts at its clip and stop markers: the stage before the first clip and the setup between clips unfilmed, each clip its own schedule from 0, titled by the stop that ends it", () => {
    expect(steps.stage).toEqual([{ who: "step:2", do: "click" }]);
    expect(steps.clips).toEqual([
      { name: "play-two", title: "Play the second step", schedule: [{ t: 0, who: "play", do: "click", hold: 1 }], tail: 51 },
      { name: "play-four", schedule: [{ t: 0, who: "play", do: "click", hold: 1 }], tail: 39 },
    ]);
    expect(steps.setups).toEqual([{ before: "play-four", gestures: [{ who: "step:4", do: "click" }] }]);
  });

  it("names each clip's parameter by the clip, titled as the clip is, offers `clip` to film one of them alone, and takes its seed as a number", () => {
    expect(steps.parameters.map((p) => [p.name, p.title, p.default])).toEqual([
      ["play-two", "Play the second step", steps.clips[0]!.schedule],
      ["play-four", "play-four", steps.clips[1]!.schedule],
      ["clip", "Clip", undefined],
      ["seed", undefined, 7],
    ]);
    expect(steps.parameters[2]!.type).toEqual({ kind: "choice", options: [{ id: "play-two", title: "Play the second step" }, { id: "play-four" }] });
    expect(steps.parameters[3]!.type).toEqual({ kind: "number" });
  });

  it("ends each clip where its stop is: the performer's hold after its last gesture, in frames, held within the house's hold", () => {
    // play-two's click ends at 4.806 s and its stop is at 6.5 s; play-four's at 8.701 s and 10 s.
    expect(steps.clips.map((c) => c.tail)).toEqual([51, 39]);
    // The house's hold, overridden, bounds it: at most 30 frames, at least 45.
    expect(fromPerformance(fixture("steps"), { pacing: { hold: [3, 30] } }).clips.map((c) => c.tail)).toEqual([30, 30]);
    expect(fromPerformance(fixture("steps"), { pacing: { hold: [45, 90] } }).clips.map((c) => c.tail)).toEqual([51, 45]);
  });

  it("titles a clip its stop left untitled from the titles the recipe passes, its stop's own title first", () => {
    const titled = fromPerformance(fixture("steps"), { titles: { "play-two": "Not this one", "play-four": "Play the fourth step" } });
    expect(titled.clips.map((c) => c.title)).toEqual(["Play the second step", "Play the fourth step"]);
    expect(titled.parameters.find((p) => p.name === "play-four")?.title).toBe("Play the fourth step");
  });

  it("is about its video when the performer left about empty", () => {
    expect(steps.about).toBe("The steps performance.");
  });
});

describe("an action's words", () => {
  it("name what it acted on by the name it's given, trimmed, else by its key", () => {
    expect(wordsOf({ who: "testid:details", do: "click" }, "  Details\n ")).toBe("Click Details");
    expect(wordsOf({ who: "field:note", do: "type", text: "hi" }, "the note field")).toBe('Type "hi" into the note field');
    expect(wordsOf({ who: "field:note", do: "press", key: "Enter" }, "the note field")).toBe("Press Enter");
    expect(wordsOf({ who: "step:3", do: "click" })).toBe("Click step 3");
    expect(wordsOf({ who: "step:3", do: "click" }, "   ")).toBe("Click step 3");
  });

  it("keep to the key when the name is too long to read as one: a container's whole text", () => {
    expect(wordsOf({ who: "card:2", do: "click" }, "Version 2 · saved by Ben on 7 October with three changes to the plan")).toBe("Click card 2");
  });

  // A tutorial's captions are these: what the verb is and what it was given, as a reader would say it.
  describe("of a provider's verb", () => {
    const annotate = { title: "Add a shape annotation", run: async () => undefined, fields: [{ name: "shape", title: "Shape", type: { kind: "choice" as const, options: [{ id: "arrow", title: "Arrow" }, { id: "rectangle", title: "Frame" }] } }] };
    const label = { title: "Type annotation text", run: async () => undefined, fields: [{ name: "text", title: "Text", type: { kind: "text" as const } }, { name: "bold", title: "Bold", type: { kind: "boolean" as const } }] };
    it("are its title, what it acted on and its arguments", () => {
      expect(verbWords(annotate, { who: "page", do: "annotate", shape: "rectangle" })).toBe("Add a shape annotation: Frame");
      expect(verbWords(annotate, { who: "page", do: "annotate", shape: "ellipse" })).toBe("Add a shape annotation: ellipse");
      expect(verbWords(label, { who: "page", do: "type-annotation", text: "  The  motor\nunit ", bold: true })).toBe('Type annotation text: "The motor unit", bold');
      expect(verbWords({ title: "Select", run: async () => undefined, fields: [{ name: "parts", title: "Parts", type: { kind: "entries", of: "part" } }] }, { who: "page", do: "select", parts: ["part:Battery", "part:Cap"] })).toBe("Select: Battery and Cap");
    });
    it("are its title alone when it was given nothing, and leave out an argument that is a pose, a position in px, a false, an empty text or a long text's tail", () => {
      expect(verbWords(annotate, { who: "page", do: "annotate" })).toBe("Add a shape annotation");
      const fields = [{ name: "speed", title: "Speed", type: { kind: "number" as const } }, { name: "x", title: "At x", type: { kind: "number" as const, unit: "px" } }];
      expect(verbWords({ title: "Seek", run: async () => undefined, fields }, { who: "page", do: "seek", speed: 1.5, x: 240 })).toBe("Seek: 1.5");
      expect(verbWords(label, { who: "page", do: "type-annotation", text: "", bold: false })).toBe("Type annotation text");
      expect(verbWords({ title: "View", run: async () => undefined, fields: [{ name: "pose", title: "Pose", type: { kind: "value" as const, name: "cameraView" } }] }, { who: "page", do: "view", pose: { zoom: 2 } })).toBe("View");
      expect(verbWords(label, { who: "page", do: "type-annotation", text: "x".repeat(60) })).toBe(`Type annotation text: "${"x".repeat(39)}…"`);
    });
    it("name what they acted on before their arguments", () => {
      expect(verbWords({ ...annotate, title: "Pick" }, { who: "step:3", do: "pick", shape: "arrow" }, "Hi-hat")).toBe("Pick Hi-hat: Arrow");
    });
  });
});

describe("a 3D performance's view moves, as camera actions (HomeStudio#99)", () => {
  const mods = { ctrl: false, meta: false, alt: false, shift: false };
  const canvas: PerformedTarget = { kind: "canvas", args: { x: 0.5, y: 0.4 }, box: [0, 60, 1000, 600], at: [0.6, 0.4] };
  const list = { kind: "list", args: {}, box: [1000, 60, 280, 600] as [number, number, number, number], at: [0.5, 0.5] as [number, number] };
  const row = { kind: "row", args: { n: 3 }, box: [1000, 280, 280, 40] as [number, number, number, number], at: [0.5, 0.5] as [number, number] };
  const play = { kind: "play", args: {}, box: [600, 650, 40, 40] as [number, number, number, number], at: [0.5, 0.5] as [number, number] };
  const pose = (n: number) => ({ position: [n, 0.2, -0.3], rotation: [0, 0.9, 0, -0.3], zoom: 3 + n, distance: 0.33 });
  const view = (t: number, n: number) => ({ type: "view" as const, t, view: pose(n) });
  const down = (t: number, x: number, y: number, target: PerformedTarget) => ({ type: "down" as const, t, x, y, button: "left" as const, mods, target });
  const performance = {
    version: 1,
    video: "turntable",
    viewport: { width: 1280, height: 720 },
    events: [
      // The app reports where its view starts: no gesture moved it.
      view(500, 0),
      // In the stage, the performer turns the view by dragging the canvas.
      down(1000, 600, 300, canvas),
      { type: "move", t: 1100, x: 650, y: 300 },
      view(1050, 1),
      view(1150, 2),
      { type: "move", t: 1200, x: 700, y: 300 },
      view(1250, 3),
      { type: "up", t: 1300, x: 700, y: 300 },
      { type: "clip", t: 2000, name: "turn" },
      down(3000, 1140, 300, row),
      { type: "up", t: 3010, x: 1140, y: 300 },
      // A drag on the canvas that turns the view for 1.1 s, sampled every 100 ms.
      down(4000, 600, 300, canvas),
      ...Array.from({ length: 11 }, (_, i) => [{ type: "move" as const, t: 4020 + i * 100, x: 600 + i * 10, y: 300 }, view(4100 + i * 100, 10 + i)]).flat(),
      { type: "up", t: 5200, x: 710, y: 300 },
      // A turn of the wheel on the canvas zooms it.
      { type: "wheel", t: 6000, x: 600, y: 300, dy: -240, target: canvas },
      view(6010, 30),
      { type: "moment", t: 7000, name: "turned" },
      // Turns of the wheel on a list move no view: they scroll it.
      { type: "wheel", t: 7500, x: 1100, y: 300, dy: 300, target: list },
      { type: "wheel", t: 7600, x: 1100, y: 300, dy: 200, target: list },
      { type: "stop", t: 8000, title: "Turn it" },
      { type: "clip", t: 9000, name: "play" },
      down(10000, 620, 670, play),
      { type: "up", t: 10005, x: 620, y: 670 },
      // Play eases the view to the step's own: the app moved it, and plays it again when Play is clicked.
      view(10240, 40),
      view(10340, 41),
      view(10440, 42),
      { type: "stop", t: 12000 },
    ],
  } as Performance;

  const turned = fromPerformance(performance, { camera: true });

  it("thins each run of view samples the performer's drag or wheel made to one keyframe where it settles: the pose sampled last, moved to over the motion's length, clamped 12 to 90 frames", () => {
    expect(turned.clips[0]!.camera).toEqual([
      // The stage's turn: the clip opens on it, at once.
      { t: 0, do: "view", pose: pose(3), move: 0 },
      // The click is 0.4 s + 1 s; the 990 ms pause before the drag is held 30 frames, then 1.1 s of turn, 33 frames.
      { t: 2.4, do: "view", pose: pose(20), move: 33 },
      // 900 ms later, the wheel's zoom: 10 ms of motion takes the house's least, 12 frames.
      { t: 4.4, do: "view", pose: pose(30), move: 12 },
    ]);
  });

  it("leaves out of the schedule the drag and the wheel the camera actions stand for, and scrolls for a wheel that moved no view, its turns run together", () => {
    expect(turned.stage).toEqual([]);
    expect(turned.clips[0]!.schedule).toEqual([
      { t: 0.4, who: "row:3", do: "click", hold: 1 },
      { t: 5.8, who: "turned", do: "moment" },
      { t: 5.8, who: "list", do: "scroll", dy: 500, hold: 1.2 },
    ]);
  });

  it("leaves the view the app moved itself to the gestures that made it: Play's ease is no camera action", () => {
    expect(turned.clips[1]!.camera).toEqual([]);
    expect(turned.clips[1]!.schedule).toEqual([{ t: 0.4, who: "play", do: "click", hold: 1 }]);
  });

  it("offers each clip's camera track as a view parameter of the producer's cameraAction, after its schedule", () => {
    expect(turned.parameters.map((p) => [p.name, p.type, p.role])).toEqual([
      ["turn", { kind: "values", name: "webAction" }, undefined],
      ["turn-camera", { kind: "values", name: "cameraAction" }, "view"],
      ["play", { kind: "values", name: "webAction" }, undefined],
      ["play-camera", { kind: "values", name: "cameraAction" }, "view"],
      ["clip", { kind: "choice", options: [{ id: "turn", title: "Turn it" }, { id: "play" }] }, undefined],
    ]);
    expect(turned.parameters[1]!.default).toBe(turned.clips[0]!.camera);
    expect(turned.parameters[1]!.title).toBe("Turn it · camera");
  });

  it("takes the producer's verb, and settles a run only after a longer stillness when asked", () => {
    const orbit = fromPerformance(performance, { camera: { verb: "orbit" } });
    expect(orbit.clips[0]!.camera!.map((a) => a.do)).toEqual(["orbit", "orbit", "orbit"]);
    // Samples 100 ms apart are one run unless stillness is under 100 ms.
    const choppy = fromPerformance(performance, { camera: { settle: 90 } });
    expect(choppy.clips[0]!.camera!.length).toBeGreaterThan(3);
  });

  it("without the camera asked for, reads every view past and plays the drag and the wheel as gestures, as before", () => {
    const plain = fromPerformance(performance);
    expect(plain.clips[0]!.camera).toBeUndefined();
    expect(plain.parameters.map((p) => p.name)).toEqual(["turn", "play", "clip"]);
    expect(plain.stage.map((g) => g.do)).toEqual(["drag"]);
    expect(plain.clips[0]!.schedule.map((a) => a.do)).toEqual(["click", "drag", "scroll", "moment", "scroll"]);
  });
});

describe("a camera-move event, a recorder's whole move of the 3D view, as camera actions (#221)", () => {
  const mods = { ctrl: false, meta: false, alt: false, shift: false };
  const canvas: PerformedTarget = { kind: "canvas", args: { x: 0.5, y: 0.4 }, box: [0, 60, 1000, 600], at: [0.6, 0.4] };
  const pose = (n: number) => ({ position: [n, 0.2, -0.3], rotation: [0, 0.9, 0, -0.3], zoom: 3 + n, distance: 0.33 });
  const move = (t: number, until: number, from: number, to: number, keyframes?: number[]) => ({
    type: "camera-move" as const, t, until, from: pose(from), to: pose(to), ...(keyframes ? { keyframes: keyframes.map(pose) } : {}),
  });
  const down = (t: number, x: number, y: number) => ({ type: "down" as const, t, x, y, button: "left" as const, mods, target: canvas });
  const performance = {
    version: 3,
    video: "turntable",
    viewport: { width: 1280, height: 720 },
    events: [
      { type: "clip", t: 0, name: "turn" },
      // Moved with no pointer on the canvas (a key, a trackpad): at its own time, one action over its span.
      move(1000, 2100, 0, 10),
      // A drag that began the move: the drag leaves the schedule, the move's actions begin where it was pressed.
      down(4000, 600, 300),
      { type: "move", t: 4100, x: 650, y: 300 },
      move(4050, 5050, 10, 20, [14, 17]),
      { type: "up", t: 5100, x: 700, y: 300 },
      // A turn of the wheel that began one.
      { type: "wheel", t: 7000, x: 600, y: 300, dy: -240, target: canvas },
      move(7010, 7010, 20, 30),
      { type: "moment", t: 8000, name: "turned" },
      { type: "stop", t: 9000 },
    ],
  } as Performance;
  const turned = fromPerformance(performance, { camera: true });

  it("is one camera action to `to`, over the move's span", () => {
    // 1 s of stillness before it is held 30 frames (the house's 0.3 s least to its 3 s most); the span is 1.1 s: 33 frames.
    expect(turned.clips[0]!.camera![0]).toEqual({ t: 1, do: "view", pose: pose(10), move: 33 });
  });

  it("makes each keyframe an action of its own, evenly spaced across the span, and the last the move's `to`", () => {
    // Pressed at 4000, 1.9 s after the first move ended: held 57 frames. Three pieces over 4050..5050 (1 s): 333 ms each, from the press: 4050, 4383, 4717, 5050.
    const [, a, b, c] = turned.clips[0]!.camera!;
    expect([a, b, c].map((x) => x!.pose)).toEqual([pose(14), pose(17), pose(20)]);
    expect([a, b, c].map((x) => x!.move)).toEqual([12, 12, 12]);
    expect(b!.t).toBeCloseTo(a!.t + 0.4, 5);
    expect(turned.clips[0]!.camera!.map((x) => x.do)).toEqual(Array(5).fill("view"));
  });

  it("is taken by the drag or the wheel that began it, which leave the schedule", () => {
    expect(turned.clips[0]!.camera!.length).toBe(5);
    expect(turned.clips[0]!.camera!.at(-1)!.pose).toEqual(pose(30));
    expect(turned.clips[0]!.schedule.map((a) => a.do)).toEqual(["moment"]);
  });

  it("reads the same as the view samples of the old recorders, every 100 ms along a move", () => {
    const views = (from: number, to: number, t: number, until: number) => {
      const n = Math.ceil((until - t) / 100);
      return Array.from({ length: n + 1 }, (_, i) => ({ type: "view" as const, t: i === n ? until : t + i * 100, view: pose(i === n ? to : from) }));
    };
    const base = { version: 1, video: "v", viewport: { width: 1280, height: 720 } };
    const old = fromPerformance({ ...base, events: [{ type: "clip", t: 0, name: "a" }, down(1000, 600, 300), ...views(0, 5, 1050, 2050), { type: "up", t: 2100, x: 650, y: 300 }, { type: "stop", t: 3000 }] } as Performance, { camera: true });
    const native = fromPerformance({ ...base, events: [{ type: "clip", t: 0, name: "a" }, down(1000, 600, 300), move(1050, 2050, 0, 5), { type: "up", t: 2100, x: 650, y: 300 }, { type: "stop", t: 3000 }] } as Performance, { camera: true });
    expect(native.clips).toEqual(old.clips);
    expect(native.clips[0]!.camera).toHaveLength(1);
  });

  it("is read past like a view sample when the recipe asks for no camera", () => {
    const plain = fromPerformance(performance);
    expect(plain.clips[0]!.camera).toBeUndefined();
    expect(plain.notes).toEqual([]);
  });
});

describe("a producer's own events, read by its event hook as its verbs", () => {
  const mods = { ctrl: false, meta: false, alt: false, shift: false };
  const target = (kind: string, args: Record<string, unknown>, box: [number, number, number, number]): PerformedTarget => ({ kind, args, box, at: [0.5, 0.5] });
  const down = (t: number, x: number, y: number, on: PerformedTarget) => ({ type: "down" as const, t, x, y, button: "left" as const, mods, target: on });
  const up = (t: number, x: number, y: number) => ({ type: "up" as const, t, x, y });
  /** What a recorder in the workshop writes for a command the app ran: its name, and its args by name. */
  const command = (t: number, name: string, args: Record<string, unknown> = {}) => ({ type: "command", t, name, args });
  const performance: Performance = {
    version: 1,
    video: "workshop",
    viewport: { width: 1280, height: 720 },
    events: [
      { type: "clip", t: 0, name: "pick" },
      // A part's row clicked, and the command it ran 50 ms later.
      down(1000, 1100, 300, target("part", { name: "Battery" }, [1000, 280, 280, 40])),
      up(1010, 1100, 300),
      command(1060, "SelectPartOrPartGroup", { part: "Battery" }),
      // A pick in the 3D view: a point of the canvas, then the command.
      down(3000, 400, 420, target("canvas", { x: 0.4, y: 0.6 }, [0, 60, 1000, 600])),
      up(3008, 400, 420),
      command(3100, "SelectPartOrPartGroup", { part: "Lid" }),
      // The chord that ran a command.
      { type: "key", t: 5000, key: "z", mods: { ...mods, ctrl: true } },
      command(5020, "Undo"),
      // A click that ran no command stays a click.
      down(6000, 620, 670, target("play", {}, [600, 650, 40, 40])),
      up(6010, 620, 670),
      // A command no pointer asked for (990 ms after the click): the verb alone, paced as a click.
      command(7000, "SetCamera"),
      // One the hook drops, and an event of the recorder's own no hook reads.
      command(7500, "Internal"),
      { type: "selection", t: 8000, parts: ["Lid"] },
      // A command the app ran on the press, before it was let go.
      down(9000, 1100, 400, target("step", { n: 4 }, [1000, 380, 280, 40])),
      command(9005, "SelectStep", { step: 4 }),
      up(9050, 1100, 400),
      { type: "stop", t: 10000 },
    ],
  };
  /** The producer's hook: each command by name as its verb, who naming what it acted on; the rest left to the house. */
  const event: EventHook = (e) => {
    if (e.type !== "command") return undefined;
    const args = e.args as Record<string, unknown>;
    switch (e.name) {
      case "SelectPartOrPartGroup":
        return { do: "select-part", who: `part:${String(args.part)}` };
      case "SelectStep":
        return { do: "select-step", who: `step:${String(args.step)}` };
      case "Undo":
        return { do: "undo", who: "page" };
      case "SetCamera":
        return { do: "step-camera", who: "page" };
      default:
        return null;
    }
  };

  it("without a hook, reads its own events past and says so, converting the rest as before", () => {
    const plain = fromPerformance(performance);
    expect(plain.clips[0]!.schedule).toEqual([
      { t: 0.4, who: "part:Battery", do: "click", hold: 1 },
      { t: 2.8, who: "at:0.4,0.6", do: "click", hold: 1 },
      { t: 5.8, who: "at:0.4,0.6", do: "press", key: "Control+z", hold: 0.2 },
      { t: 6.4, who: "play", do: "click", hold: 1 },
      { t: 9.8, who: "step:4", do: "click", hold: 1 },
    ]);
    expect(plain.notes).toEqual(["6 command events were read past: no event hook reads them.", "1 selection event was read past: no event hook reads it."]);
  });

  it("turns each command into its verb, which takes the place of the click or key that asked for it, at its time and pace; one no pointer asked for is paced as a click", () => {
    const read = fromPerformance(performance, { event });
    expect(read.clips[0]!.schedule).toEqual([
      // The row's click, as select-part on the part it named: the same second and hold.
      { t: 0.4, who: "part:Battery", do: "select-part", hold: 1 },
      // The canvas pick at:0.4,0.6 is only the way to select-part part:Lid.
      { t: 2.8, who: "part:Lid", do: "select-part", hold: 1 },
      // Control+z is the way to undo, paced as the press it was.
      { t: 5.8, who: "page", do: "undo", hold: 0.2 },
      { t: 6.4, who: "play", do: "click", hold: 1 },
      // 990 ms after the click, less the move: 12 frames held, then a click's 30.
      { t: 7.8, who: "page", do: "step-camera", hold: 1 },
      // The press it ran on, from its down to its release.
      { t: 10.2, who: "step:4", do: "select-step", hold: 1 },
    ]);
    // The dropped command leaves nothing; the event no hook reads is noted.
    expect(read.notes).toEqual(["1 selection event was read past: no event hook reads it."]);
  });

  it("leaves a click that a command follows too late, or on something else, as a click", () => {
    const late = fromPerformance({ ...performance, events: [down(1000, 10, 10, target("part", { name: "Wing" }, [0, 0, 20, 20])), up(1010, 10, 10), command(1511, "SelectPartOrPartGroup", { part: "Wing" })] }, { event });
    expect(late.clips[0]!.schedule.map((a) => [a.do, a.who])).toEqual([["click", "part:Wing"], ["select-part", "part:Wing"]]);
    const other = fromPerformance({ ...performance, events: [down(1000, 10, 10, target("play", {}, [0, 0, 20, 20])), up(1010, 10, 10), command(1100, "SelectPartOrPartGroup", { part: "Wing" })] }, { event });
    expect(other.clips[0]!.schedule.map((a) => [a.do, a.who])).toEqual([["click", "play"], ["select-part", "part:Wing"]]);
  });

  it("pairs the house's way unless the producer says its own", () => {
    expect(absorbs({ who: "part:Wing", do: "click" }, { who: "part:Wing", do: "select-part" }, 500)).toBe(true);
    expect(absorbs({ who: "at:0.4,0.6", do: "drag" }, { who: "part:Wing", do: "select-part" }, 20)).toBe(true);
    expect(absorbs({ who: "field:note", do: "type", text: "x" }, { who: "page", do: "rename" }, 20)).toBe(false);
    expect(absorbs({ who: "part:Wing", do: "scroll" }, { who: "part:Wing", do: "select-part" }, 20)).toBe(false);
    // A producer whose canvas is a word of its own says so.
    const canvas = (before: Gesture, by: Gesture, gap: number) => gap <= 200 && (before.who === "canvas" || before.who === by.who);
    const own = fromPerformance(
      { ...performance, events: [down(1000, 10, 10, target("canvas", {}, [0, 0, 20, 20])), up(1010, 10, 10), command(1100, "SelectPartOrPartGroup", { part: "Wing" })] },
      { event, absorbs: canvas },
    );
    expect(own.clips[0]!.schedule).toEqual([{ t: 0, who: "part:Wing", do: "select-part", hold: 1 }]);
  });

  it("keeps the cuts: a command in the stage or a setup is its verb there, untimed", () => {
    const cut = fromPerformance(
      {
        ...performance,
        events: [
          command(500, "SelectStep", { step: 2 }),
          { type: "clip", t: 1000, name: "one" },
          down(1500, 10, 10, target("play", {}, [0, 0, 20, 20])),
          up(1510, 10, 10),
          { type: "stop", t: 3000 },
          down(3500, 10, 10, target("step", { n: 4 }, [0, 0, 20, 20])),
          up(3510, 10, 10),
          command(3550, "SelectStep", { step: 4 }),
          { type: "clip", t: 4000, name: "two" },
          command(4500, "Undo"),
          { type: "stop", t: 6000 },
        ],
      },
      { event },
    );
    expect(cut.stage).toEqual([{ who: "step:2", do: "select-step" }]);
    expect(cut.setups).toEqual([{ before: "two", gestures: [{ who: "step:4", do: "select-step" }] }]);
    expect(cut.clips.map((c) => [c.name, c.schedule])).toEqual([
      ["one", [{ t: 0, who: "play", do: "click", hold: 1 }]],
      ["two", [{ t: 0, who: "page", do: "undo", hold: 1 }]],
    ]);
  });

  it("lets the hook read a house event its own way, keep a hold it says, or give several gestures for one", () => {
    const hooked = fromPerformance(
      {
        ...performance,
        events: [
          { type: "key", t: 1000, key: "F2", mods },
          command(2000, "Rename", { from: "Lid", to: "Cap" }),
          down(3000, 10, 10, target("play", {}, [0, 0, 20, 20])),
          up(3010, 10, 10),
        ],
      },
      {
        event: (e) =>
          e.type === "key" && e.key === "F2"
            ? null
            : e.type === "command"
              ? [{ who: `part:${String((e.args as { from: string }).from)}`, do: "select-part" }, { who: "page", do: "rename", name: "Cap", hold: 2, t: 99 }]
              : undefined,
      },
    );
    expect(hooked.clips[0]!.schedule).toEqual([
      // F2 dropped: 1 s after it, less the move, 12 frames held, then a click's pace.
      { t: 0.4, who: "part:Lid", do: "select-part", hold: 1 },
      // Right after, held as long as the hook said; its t is the house's.
      { t: 1.4, who: "page", do: "rename", name: "Cap", hold: 2 },
      { t: 3.8, who: "play", do: "click", hold: 1 },
    ]);
  });

  it("uses a who the recorder wrote as it is, before the producer's key", () => {
    const written = fromPerformance(
      { ...performance, events: [down(1000, 10, 10, { ...target("row", { n: 3 }, [0, 0, 20, 20]), who: "part:Battery" }), up(1010, 10, 10)] },
      { key: () => "never" },
    );
    expect(written.clips[0]!.schedule[0]!.who).toBe("part:Battery");
  });
});

describe("a producer's fold, reading runs of gestures as one of its verbs", () => {
  const mods = { ctrl: false, meta: false, alt: false, shift: false };
  const on = (who: string) => ({ kind: "x", args: {}, box: [0, 0, 20, 20] as [number, number, number, number], at: [0.5, 0.5] as [number, number], who });
  const click = (t: number, who: string) => [
    { type: "down" as const, t, x: 10, y: 10, button: "left" as const, mods, target: on(who) },
    { type: "up" as const, t: t + 50, x: 10, y: 10 },
  ];
  const performance: Performance = {
    version: 3,
    video: "fold",
    events: [
      { type: "clip", t: 0, name: "clip-1" },
      ...click(1000, "review"),
      ...click(2000, "search"),
      { type: "key", t: 2300, key: "e", mods, editable: true },
      { type: "key", t: 2350, key: "d", mods, editable: true },
      { type: "moment", t: 2500, name: "picked" },
      ...click(3000, "send"),
      { type: "request", t: 3200, method: "POST", path: "/api/v1/revisions", status: 201 },
      ...click(5000, "close"),
      { type: "stop", t: 6000 },
    ],
  };
  // The producer's: review, search, typing and send are one helper, its reviewer what was typed; the request is told it in the context.
  const seen: { gestures: unknown[]; events: number }[] = [];
  const fold: FoldHook = (gestures, { events }) => {
    seen.push({ gestures: gestures.map((g) => [g.gesture.do, g.gesture.who, g.start, g.end, g.event?.type]), events: events.length });
    const from = gestures.findIndex((g) => g.gesture.who === "review");
    const to = gestures.findIndex((g) => g.gesture.who === "send");
    const typed = gestures.find((g) => g.gesture.do === "type")?.gesture.text;
    return from < 0 || to < 0 ? [] : [{ from, to, gesture: { do: "request-review", who: "page", reviewer: typed } }, { from: to, to: to + 1, gesture: { do: "overlapping", who: "page" } }];
  };
  const event: EventHook = (e) => (e.type === "request" ? null : undefined);

  it("hands it each section's gestures with their times and the events they began on, and every event of the performance", () => {
    seen.length = 0;
    fromPerformance(performance, { event, fold });
    // The stage and the setup after the clip have no gestures, and aren't asked about.
    expect(seen).toEqual([
      {
        gestures: [
          ["click", "review", 1000, 1050, "down"],
          ["click", "search", 2000, 2050, "down"],
          ["type", "search", 2300, 2350, "key"],
          ["click", "send", 3000, 3050, "down"],
          ["click", "close", 5000, 5050, "down"],
        ],
        events: 14,
      },
    ]);
  });

  it("puts the run's one gesture at its first's place, as long as the run took at house pacing, a moment in it after it; an overlapping run is passed over", () => {
    const [clip] = fromPerformance(performance, { event, fold }).clips;
    expect(clip!.schedule).toEqual([
      // Three clicks of 30 frames and two keys of 2: 94 frames.
      { t: 0.4, do: "request-review", who: "page", reviewer: "ed", hold: 3.133 },
      // Marked during the run, right after it; the pause before the next click is from the run's end.
      { t: 3.533, who: "picked", do: "moment" },
      { t: 4.9, who: "close", do: "click", hold: 1 },
    ]);
  });

  it("keeps a hold the gesture says", () => {
    const held: FoldHook = () => [{ from: 0, to: 1, gesture: { do: "two", who: "page", hold: 0.5 } }];
    expect(fromPerformance(performance, { event, fold: held }).clips[0]!.schedule[0]).toEqual({ t: 0.4, do: "two", who: "page", hold: 0.5 });
  });

  it("reads the performance's gestures for a recorder to show, the fold applied, at the performer's own times", () => {
    expect(readGestures(performance, { event, fold }).map((s) => [s.kind, s.name, s.gestures.map((g) => [g.gesture.do, g.start, g.end])])).toEqual([
      ["stage", undefined, []],
      ["clip", "clip-1", [["request-review", 1000, 3050], ["moment", 3050, 3050], ["click", 5000, 5050]]],
      ["setup", undefined, []],
    ]);
  });
});

describe("a who of Playwright locator code, in words", () => {
  it("is its last link's name, text, label or test id", () => {
    expect(locatorWords("getByRole('button', { name: 'Request Review' })")).toBe("Request Review");
    expect(locatorWords("getByLabel('Request Review').getByRole('button', { name: 'Send it' }).nth(1)")).toBe("Send it");
    expect(locatorWords("getByTestId('add-empty-step-button')")).toBe("add empty step button");
    expect(locatorWords("getByText('Don\\'t')")).toBe("Don't");
    expect(locatorWords("part:Battery")).toBeNull();
    expect(wordsOf({ do: "click", who: "getByRole('tab', { name: 'Version history' })" })).toBe("Click Version history");
  });
});

describe("an action that throws names itself (#222)", () => {
  // Nothing here touches a page: an unknown who throws before it is looked for.
  const camera = { page: {}, frame: 0, clip: () => undefined, region: () => undefined, hold: async () => undefined, unfilmed: (run: () => Promise<void>) => run() } as never;
  const page = {} as never;
  const vocabulary = () => null;
  const thrown = async (run: () => Promise<unknown>) => run().then(() => null, (e: Error & { failedAt?: unknown }) => e.failedAt);
  const provider = { vocabulary, residueOf: (a: { do: string }) => (a.do === "click" ? "locator" : null) };

  it("is marked with its section, place, verb and who in the stage, in a setup before a clip and in a clip, the provider's residue with it", async () => {
    const stage = [{ who: "page", do: "moment" }, { who: "step:9", do: "click" }];
    expect(await thrown(() => perform(page, stage, provider))).toEqual({ section: "stage", index: 1, do: "click", who: "step:9", residue: "locator" });
    const clips = [{ name: "first", schedule: [{ t: 0, who: "step:1", do: "click" }] }, { name: "second", schedule: [{ t: 0, who: "step:2", do: "press", key: "x" }] }];
    const setups = [{ before: "first", gestures: [{ who: "step:3", do: "type", text: "x" }] }];
    expect(await thrown(() => take(camera, { clips, setups }, provider))).toEqual({ section: "setup", clip: "first", index: 0, do: "type", who: "step:3" });
    expect(await thrown(() => take(camera, { clips, setups: [] }, provider))).toEqual({ section: "clip", clip: "first", index: 0, do: "click", who: "step:1", residue: "locator" });
    expect(await thrown(() => play(camera, clips[1]!, provider))).toEqual({ section: "clip", clip: "second", index: 0, do: "press", who: "step:2" });
  });

  it("carries no residue without a hook, or when the hook throws", async () => {
    const stage = [{ who: "step:9", do: "click" }];
    expect(await thrown(() => perform(page, stage, vocabulary))).toEqual({ section: "stage", index: 0, do: "click", who: "step:9" });
    expect(await thrown(() => perform(page, stage, { vocabulary, residueOf: () => { throw new Error("no"); } }))).toEqual({ section: "stage", index: 0, do: "click", who: "step:9" });
  });
});
