import { afterEach, describe, expect, it, vi } from "vitest";
import type { Locator, Page } from "playwright-core";
import type { WebRecipe } from "@homestudio/contract/browser";
import { FPS, FilmCancelled, FilmTimeout, FrameCamera, asExpression, ease, type CameraOptions } from "../src/camera";
import { PAGE } from "../src/page";

/**
 * A page that only remembers what the camera asked of it, in order: no browser. Its `evaluate`
 * runs the camera's per-frame sample (plain JavaScript) in Node, so a recipe's `read` and
 * `regions` are really called; everything meant for the page's window is logged instead.
 */
function fakePage(options: { viewport?: { width: number; height: number } | null; now?: number; pauseAt?: (time: number) => void; screenshot?: () => Promise<Buffer> } = {}) {
  const log: unknown[][] = [];
  const handlers = new Map<string, ((request: unknown) => void)[]>();
  let shots = 0;
  const page = {
    on(event: string, handler: (request: unknown) => void) {
      handlers.set(event, [...(handlers.get(event) ?? []), handler]);
    },
    async evaluate(fn: unknown, arg?: { x: number; y: number; down: boolean }) {
      if (typeof fn === "string") return (0, eval)(fn);
      if (arg && "x" in arg) return void log.push(["draw", { ...arg }]);
      if (String(fn).includes("Date.now")) return options.now ?? 1_000_000;
      return undefined;
    },
    clock: {
      async pauseAt(time: number) {
        log.push(["pauseAt", time]);
        options.pauseAt?.(time);
      },
      async runFor(ms: number) {
        log.push(["runFor", ms]);
      },
    },
    viewportSize: () => (options.viewport === undefined ? { width: 1280, height: 720 } : options.viewport),
    mouse: {
      move: async (x: number, y: number) => void log.push(["move", x, y]),
      click: async (x: number, y: number, o: unknown) => void log.push(["click", x, y, o]),
      down: async () => void log.push(["down"]),
      up: async () => void log.push(["up"]),
      wheel: async (dx: number, dy: number) => void log.push(["wheel", dx, dy]),
    },
    keyboard: {
      type: async (text: string) => void log.push(["type", text]),
      press: async (key: string) => void log.push(["press", key]),
    },
    async screenshot() {
      log.push(["screenshot"]);
      return options.screenshot ? options.screenshot() : Buffer.from(`frame ${shots++}`);
    },
  };
  const emit = (event: string, request: unknown) => handlers.get(event)?.forEach((h) => h(request));
  const of = (kind: string) => log.filter((e) => e[0] === kind).map((e) => e.slice(1));
  return { page: page as unknown as Page, log, emit, of };
}

function camera(more: Partial<CameraOptions> & { page?: ReturnType<typeof fakePage> } = {}) {
  const fake = more.page ?? fakePage();
  const pngs: string[] = [];
  const cam = new FrameCamera(fake.page, { scale: 1, read: null, regions: null, sink: async (png) => void pngs.push(png.toString()), ...more });
  return { cam, pngs, ...fake };
}

/** A locator whose box is `box()` each time it's asked, on the page while `present()` says so. */
function fakeLocator(box: () => { x: number; y: number; width: number; height: number } | null, present: () => boolean = () => true): Locator {
  const one = { boundingBox: async () => box() };
  return { count: async () => (present() ? 1 : 0), first: () => one } as unknown as Locator;
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("ease", () => {
  it("goes from 0 to 1, through a half at the middle, slow at both ends", () => {
    expect(ease(0)).toBe(0);
    expect(ease(1)).toBe(1);
    expect(ease(0.5)).toBe(0.5);
    expect(ease(0.25)).toBeCloseTo(0.0625);
    expect(ease(0.75)).toBeCloseTo(0.9375);
  });

  it("is symmetric and never goes back", () => {
    let last = 0;
    for (let i = 1; i <= 100; i++) {
      const x = i / 100;
      expect(ease(x)).toBeGreaterThanOrEqual(last);
      expect(ease(x) + ease(1 - x)).toBeCloseTo(1);
      last = ease(x);
    }
  });
});

describe("asExpression", () => {
  const run = (source: string) => (0, eval)(asExpression(source))();

  it("wraps a function or an arrow in parentheses", () => {
    expect(asExpression("() => 1")).toBe("(() => 1)");
    expect(asExpression("  function () { return 2; }\n")).toBe("(function () { return 2; })");
    expect(run("x => 3")).toBe(3);
    expect(run("(a, b) => 4")).toBe(4);
    expect(run("function named() { return 5; }")).toBe(5);
  });

  it("makes a method, as a recipe's `read() {…}` is written, a function", () => {
    expect(asExpression("read() { return 6; }")).toBe("Object.values({ read() { return 6; } })[0]");
    expect(run("read() { return 6; }")).toBe(6);
  });

  it("keeps async functions and methods async", async () => {
    expect(await run("async () => 7")).toBe(7);
    expect(await run("async x => 8")).toBe(8);
    expect(await run("async function () { return 9; }")).toBe(9);
    expect(await run("async read() { return 10; }")).toBe(10);
  });
});

describe("FrameCamera opening", () => {
  it("pauses page time a little ahead of the page's clock, puts the pointer in the middle and lets queued rAF run once", async () => {
    const { cam, log } = camera({ page: fakePage({ now: 5000, viewport: { width: 1001, height: 601 } }) });
    await cam.open();
    expect(log).toEqual([["pauseAt", 5020], ["move", 501, 301], ["runFor", 16]]);
  });

  it("pauses further ahead when the clock got there first, four times as far each time", async () => {
    const fake = fakePage({ now: 0, pauseAt: (t) => { if (t < 1000) throw new Error("Cannot fast-forward to the past"); } });
    await camera({ page: fake }).cam.open();
    expect(fake.of("pauseAt")).toEqual([[20], [80], [320], [1280]]);
  });

  it("gives up past 2 s ahead, and at once on any other error", async () => {
    const late = fakePage({ now: 0, pauseAt: () => { throw new Error("Cannot fast-forward to the past"); } });
    await expect(camera({ page: late }).cam.open()).rejects.toThrow(/to the past/);
    expect(late.of("pauseAt").map(([t]) => t)).toEqual([20, 80, 320, 1280, 5120]);

    const broken = fakePage({ now: 0, pauseAt: () => { throw new Error("Target closed"); } });
    await expect(camera({ page: broken }).cam.open()).rejects.toThrow("Target closed");
    expect(broken.of("pauseAt")).toHaveLength(1);
  });

  it("takes the middle of a 1280×720 window when the page has no viewport", async () => {
    const { cam, of } = camera({ page: fakePage({ viewport: null }) });
    await cam.open();
    expect(of("move")).toEqual([[640, 360]]);
  });
});

describe("FrameCamera's clock", () => {
  it("films the page as it found it first, then steps page time 33, 34, 33 ms a frame", async () => {
    const { cam, of } = camera();
    await cam.open();
    await cam.hold(4);
    expect(of("runFor").flat()).toEqual([16, 33, 34, 33]);
    expect(cam.rows.map((r) => [r.frame, r.t, r.speed])).toEqual([[0, 0, 1], [1, 0.033, 1], [2, 0.067, 1], [3, 0.1, 1]]);
    expect(cam.frame).toBe(4);
  });

  it(`steps a whole second in ${FPS} frames, never drifting`, async () => {
    const { cam, of } = camera();
    await cam.hold(1 + FPS * 3);
    const steps = of("runFor").flat() as number[];
    expect(steps).toHaveLength(FPS * 3);
    expect(steps.every((ms) => ms === 33 || ms === 34)).toBe(true);
    expect(steps.slice(0, FPS).reduce((a, b) => a + b, 0)).toBe(1000);
    expect(steps.reduce((a, b) => a + b, 0)).toBe(3000);
    expect(cam.rows.at(-1)?.t).toBe(3);
  });

  it("in slow motion steps 1/factor of a frame, says its speed, and is back to 1 after", async () => {
    const { cam, of } = camera();
    await cam.hold(1);
    await cam.slow(2, () => cam.hold(3));
    await cam.hold(1);
    expect(of("runFor").flat()).toEqual([17, 16, 17, 33]);
    expect(cam.rows.map((r) => [r.t, r.speed])).toEqual([[0, 1], [0.017, 0.5], [0.033, 0.5], [0.05, 0.5], [0.083, 1]]);
  });

  it("doesn't run the clock for a frame that doesn't reach a whole millisecond", async () => {
    const { cam, of } = camera();
    await cam.hold(1);
    await cam.slow(100, () => cam.hold(3));
    expect(of("runFor").flat()).toEqual([1]);
    expect(cam.rows.map((r) => r.t)).toEqual([0, 0, 0.001, 0.001]);
  });

  it("restores the speed when slow motion throws, and refuses a factor under 1", async () => {
    const { cam } = camera();
    await expect(cam.slow(4, async () => { throw new Error("boom"); })).rejects.toThrow("boom");
    await cam.hold(1);
    expect(cam.rows[0]?.speed).toBe(1);
    for (const factor of [0.5, 0, -2, NaN]) await expect(cam.slow(factor, () => cam.hold(1))).rejects.toThrow(`slow takes a factor of at least 1, not ${factor}.`);
    expect(cam.rows).toHaveLength(1);
  });

  it("unfilmed, page time still steps but no picture is taken and no row read", async () => {
    const { cam, pngs, of } = camera();
    await cam.hold(1);
    await cam.unfilmed(() => cam.hold(3));
    await cam.hold(1);
    expect(of("runFor").flat()).toEqual([33, 34, 33, 33]);
    expect(of("screenshot")).toHaveLength(2);
    expect(pngs).toEqual(["frame 0", "frame 1"]);
    expect(cam.rows.map((r) => [r.frame, r.t])).toEqual([[0, 0], [1, 0.133]]);
  });

  it("films again after an unfilmed run that throws", async () => {
    const { cam } = camera();
    await expect(cam.unfilmed(async () => { throw new Error("boom"); })).rejects.toThrow("boom");
    await cam.hold(1);
    expect(cam.rows).toHaveLength(1);
  });
});

describe("FrameCamera's rows", () => {
  it("hands each frame's picture to the sink in order and says how many there are", async () => {
    const counts: number[] = [];
    const { cam, pngs } = camera({ onFrame: (n) => counts.push(n) });
    await cam.hold(3);
    expect(pngs).toEqual(["frame 0", "frame 1", "frame 2"]);
    expect(counts).toEqual([1, 2, 3]);
  });

  it("puts a beat and a note on the next frame filmed only, and lists the beats", async () => {
    const { cam } = camera();
    await cam.hold(1);
    cam.beat("intro").note("hello");
    await cam.hold(2);
    await cam.unfilmed(async () => {
      cam.beat("hidden");
      await cam.hold(2);
    });
    await cam.hold(1);
    expect(cam.rows.map((r) => [r.beat, r.note])).toEqual([[undefined, undefined], ["intro", "hello"], [undefined, undefined], ["hidden", undefined]]);
    expect(cam.beats).toEqual([{ name: "intro", frame: 1 }, { name: "hidden", frame: 3 }]);
  });

  it("adds the recipe's read fields beside the camera's own, which a field can't overwrite", async () => {
    const { cam } = camera({ read: "read() { return { score: 3, t: 99, frame: -1, pointer: null, beat: 'x', label: 'go' }; }" });
    cam.beat("one");
    await cam.hold(1);
    expect(cam.rows[0]).toEqual({ frame: 0, t: 0, speed: 1, pointer: { x: 0, y: 0, down: false }, beat: "one", score: 3, label: "go" });
  });

  it("reads an async read, and a read that gives nothing as no fields", async () => {
    const asynchronous = camera({ read: "async () => ({ ready: true })" });
    await asynchronous.cam.hold(1);
    expect(asynchronous.cam.rows[0]?.ready).toBe(true);
    const empty = camera({ read: "() => null" });
    await empty.cam.hold(1);
    expect(Object.keys(empty.cam.rows[0]!)).toEqual(["frame", "t", "speed", "pointer"]);
  });

  it("gives the recipe's source tsx's __name helpers, which the page doesn't have", async () => {
    const { cam } = camera({
      read: "read() { const f = __name(() => ({ a: 1 }), 'f'); return f(); }",
      regions: "regions() { const g = __name2(() => ({}), 'g'); return g(); }",
    });
    await cam.hold(1);
    expect(cam.rows[0]?.a).toBe(1);
  });

  it("measures each region's box in shot px, and none for an element that isn't there or has no size", async () => {
    const box = (x: number, y: number, width: number, height: number) => `{ getBoundingClientRect: () => ({ x: ${x}, y: ${y}, width: ${width}, height: ${height} }) }`;
    const { cam } = camera({
      scale: 1.5,
      regions: `() => ({ button: ${box(10, 20.3, 100, 41)}, hidden: ${box(5, 5, 0, 10)}, flat: ${box(5, 5, 10, 0)}, gone: null, text: {} })`,
    });
    await cam.hold(1);
    expect(cam.rows[0]?.regions).toEqual({ button: [15, 30, 150, 62], hidden: null, flat: null, gone: null, text: null });
  });

  it("has no regions on a row when the recipe has none, and empty ones when it gives none", async () => {
    const none = camera();
    await none.cam.hold(1);
    expect("regions" in none.cam.rows[0]!).toBe(false);
    const empty = camera({ regions: "() => null" });
    await empty.cam.hold(1);
    expect(empty.cam.rows[0]?.regions).toEqual({});
  });
});

describe("FrameCamera's limits", () => {
  it("films until done, checking before each frame, and says how many it filmed", async () => {
    const { cam } = camera();
    expect(await cam.until(() => true)).toBe(0);
    expect(await cam.until(() => cam.frame >= 3)).toBe(3);
    expect(await cam.until(async () => cam.frame >= 5)).toBe(2);
    expect(cam.rows).toHaveLength(5);
  });

  it("fails the film after max frames of waiting, 450 when unsaid", async () => {
    const { cam } = camera();
    await expect(cam.until(() => false, { max: 4 })).rejects.toThrow(new FilmTimeout("What the recipe waited for didn't happen within 4 frames."));
    expect(cam.rows).toHaveLength(4);
    const other = camera();
    await expect(other.cam.until(() => false)).rejects.toBeInstanceOf(FilmTimeout);
    expect(other.cam.rows).toHaveLength(450);
  });

  it("stops before the next frame once cancelled", async () => {
    let stop = false;
    const { cam, of } = camera({ cancelled: () => stop });
    await cam.hold(2);
    stop = true;
    await expect(cam.hold(5)).rejects.toBeInstanceOf(FilmCancelled);
    expect(of("screenshot")).toHaveLength(2);
    expect(cam.rows).toHaveLength(2);
  });

  it("fails a frame that takes longer than 30 s", async () => {
    vi.useFakeTimers();
    const { cam } = camera({ page: fakePage({ screenshot: () => new Promise<Buffer>(() => undefined) }) });
    const failed = cam.hold(1).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(30_000);
    const error = await failed;
    expect(error).toBeInstanceOf(FilmTimeout);
    expect((error as Error).message).toBe("Frame 0 took longer than 30 s.");
  });

  it("leaves no timer behind a frame that's filmed in time", async () => {
    vi.useFakeTimers();
    const { cam } = camera();
    await cam.hold(3);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("FrameCamera waiting for the page's requests", () => {
  it("films a frame only once the page's requests have landed, or failed", async () => {
    const { cam, emit, log } = camera();
    const a = {};
    const b = {};
    emit("request", a);
    emit("request", b);
    setTimeout(() => {
      log.push(["landed"]);
      emit("requestfinished", a);
    }, 30);
    setTimeout(() => {
      log.push(["failed"]);
      emit("requestfailed", b);
    }, 60);
    await cam.hold(1);
    expect(log.map((e) => e[0])).toEqual(["landed", "failed", "screenshot"]);
  });

  it("doesn't wait for a request that started more than 5 s ago, a long poll", async () => {
    const { cam, emit, of } = camera();
    vi.spyOn(Date, "now").mockReturnValueOnce(Date.now() - 6000);
    emit("request", {});
    const started = performance.now();
    await cam.hold(1);
    expect(performance.now() - started).toBeLessThan(1000);
    expect(of("screenshot")).toHaveLength(1);
  });
});

describe("FrameCamera's pointer", () => {
  it("eases to a point over 18 frames, one frame per step, landing on it", async () => {
    const { cam, of } = camera();
    await cam.open();
    await cam.moveTo({ x: 1000, y: 360 });
    const moves = of("move").slice(1) as [number, number][];
    expect(moves).toHaveLength(18);
    expect(cam.rows).toHaveLength(18);
    expect(moves.at(-1)).toEqual([1000, 360]);
    expect(moves.map(([x]) => x)).toEqual(Array.from({ length: 18 }, (_, i) => Math.round((640 + 360 * ease((i + 1) / 18)) * 10) / 10));
    expect(cam.rows.map((r) => r.pointer.x)).toEqual(moves.map(([x]) => x));
    expect(of("draw")).toEqual([]);
  });

  it("writes it to the data track in shot px, as the regions are, and draws none into the page", async () => {
    const { cam, of } = camera({ scale: 1.5 });
    await cam.moveTo({ x: 100, y: 60.2 }, { frames: 1 });
    await cam.click({ after: 1 });
    expect(of("move")).toEqual([[100, 60.2]]);
    expect(cam.rows.map((r) => r.pointer)).toEqual([{ x: 150, y: 90.3, down: false }, { x: 150, y: 90.3, down: true }]);
    expect(of("draw")).toEqual([]);
  });

  it("takes at least one frame to move", async () => {
    const { cam, of } = camera();
    await cam.moveTo({ x: 10, y: 20 }, { frames: 0 });
    expect(of("move")).toEqual([[10, 20]]);
    expect(cam.rows).toHaveLength(1);
  });

  it("films while it waits for an element to appear, then goes to its middle, following it as it moves", async () => {
    let counted = 0;
    let looks = 0;
    // Not on the page for its first two counts; then 10 px further right each time its box is asked.
    const target = fakeLocator(() => ({ x: 100 + ++looks * 10, y: 50, width: 20, height: 10 }), () => ++counted > 2);
    const { cam, of } = camera();
    await cam.moveTo(target, { frames: 2 });
    expect(cam.rows).toHaveLength(2 + 2);
    // Look 1 ends the wait; looks 2 and 3 are the two frames': the last lands on the element's middle then.
    expect(looks).toBe(3);
    expect(of("move").at(-1)).toEqual([130 + 10, 55]);
  });

  it("goes to a share of an element's box when the target says where", async () => {
    const box = { x: 100, y: 200, width: 50, height: 20 };
    const { cam, of } = camera();
    await cam.moveTo({ locator: fakeLocator(() => box), at: { x: 0, y: 1 } }, { frames: 1 });
    expect(of("move")).toEqual([[100, 220]]);
  });

  it("stays put on a frame where the element has no box", async () => {
    let looks = 0;
    const { cam, of } = camera();
    await cam.moveTo(fakeLocator(() => (++looks === 1 ? { x: 100, y: 100, width: 0, height: 0 } : null)), { frames: 2 });
    expect(of("move")).toEqual([[0, 0], [0, 0]]);
  });

  it("clicks where the pointer is, shows the press for 3 frames, then lifts it for the rest of after", async () => {
    const { cam, of } = camera();
    await cam.moveTo({ x: 50, y: 60 }, { frames: 1 });
    await cam.click();
    expect(of("click")).toEqual([[50, 60, { button: "left", clickCount: 1 }]]);
    expect(cam.rows.slice(1).map((r) => r.pointer.down)).toEqual([true, true, true, false, false, false, false, false, false, false, false, false]);
  });

  it("clicks with the button and count asked for, and lifts the pointer even with fewer than 3 frames after", async () => {
    const { cam, of } = camera();
    await cam.click({ button: "right", count: 2, after: 2 });
    expect(of("click")).toEqual([[0, 0, { button: "right", clickCount: 2 }]]);
    expect(cam.rows.map((r) => r.pointer.down)).toEqual([true, true]);
    await cam.hold(1);
    expect(cam.rows.at(-1)!.pointer.down).toBe(false);
  });

  it("clicks a target in a one-frame hold within that frame, so the next action starts on time", async () => {
    const { cam, of, page } = camera();
    Object.assign(page, { locator: () => ({ first: () => fakeLocator(() => ({ x: 100, y: 200, width: 20, height: 10 })) }) });
    const schedule = [
      { t: 0, do: "click", who: "#go", hold: 1 / FPS },
      { t: 1 / FPS, do: "hold", hold: 2 / FPS },
    ];
    await (PAGE as unknown as WebRecipe<{ seconds: number; schedule: typeof schedule }>).film(cam, { params: { seconds: 3 / FPS, schedule }, url: "http://site.test", setup: undefined });
    expect(of("click")).toEqual([[110, 205, { button: "left", clickCount: 1 }]]);
    expect(cam.beats).toEqual([{ name: "click #go", frame: 0 }, { name: "hold", frame: 1 }]);
    expect(cam.rows).toHaveLength(3);
  });

  it("drags: presses, moves down, and releases", async () => {
    const { cam, log } = camera();
    await cam.drag({ x: 30, y: 40 }, { frames: 2 });
    expect(log.filter((e) => e[0] !== "screenshot" && e[0] !== "runFor")).toEqual([
      ["down"],
      ["move", 15, 20],
      ["move", 30, 40],
      ["up"],
    ]);
    expect(cam.rows.map((r) => r.pointer.down)).toEqual([true, true]);
  });

  it("releases a drag that's stopped partway", async () => {
    let stop = false;
    const { cam, of } = camera({ cancelled: () => stop, onFrame: () => (stop = true) });
    await expect(cam.drag({ x: 30, y: 40 }, { frames: 5 })).rejects.toBeInstanceOf(FilmCancelled);
    expect(of("up")).toHaveLength(1);
    expect(cam.rows).toHaveLength(1);
    stop = false;
    await cam.hold(1);
    expect(cam.rows.at(-1)!.pointer).toEqual({ x: 7.7, y: 10.2, down: false });
  });
});

describe("FrameCamera's keys and wheel", () => {
  it("types a character at a time, 2 frames each unless said", async () => {
    const { cam, log } = camera();
    await cam.type("hé😀");
    expect(log.filter((e) => e[0] === "type" || e[0] === "screenshot").map((e) => e[1] ?? "·").join(" ")).toBe("h · · é · · 😀 · ·");
    const slow = camera();
    await slow.cam.type("ab", { perKey: 3 });
    expect(slow.cam.rows).toHaveLength(6);
  });

  it("presses a key, then films 6 frames unless said", async () => {
    const { cam, of } = camera();
    await cam.press("Enter");
    await cam.press("Control+A", { after: 1 });
    expect(of("press")).toEqual([["Enter"], ["Control+A"]]);
    expect(cam.rows).toHaveLength(7);
  });

  it("scrolls by dy over 18 frames, eased, never with a wheel of 0", async () => {
    const { cam, of } = camera();
    await cam.scroll(500);
    const wheels = of("wheel") as [number, number][];
    expect(cam.rows).toHaveLength(18);
    expect(wheels.every(([dx, dy]) => dx === 0 && dy !== 0)).toBe(true);
    expect(wheels.reduce((sum, [, dy]) => sum + dy, 0)).toBe(500);
    // Slow at both ends: the middle frame moves furthest.
    const dys = wheels.map(([, dy]) => dy);
    expect(Math.max(...dys)).toBe(dys[8]);
  });

  it("scrolls up for a dy under 0, and films every frame even when a small dy skips the wheel", async () => {
    const { cam, of } = camera();
    await cam.scroll(-3, { frames: 10 });
    expect(cam.rows).toHaveLength(10);
    expect((of("wheel") as [number, number][]).reduce((sum, [, dy]) => sum + dy, 0)).toBe(-3);
    expect(of("wheel").length).toBeLessThan(10);
    const once = camera();
    await once.cam.scroll(100, { frames: 0 });
    expect(once.of("wheel")).toEqual([[0, 100]]);
  });
});

describe("FrameCamera's takes", () => {
  it("cuts when a second clip is named once frames are filmed: the new shot starts again at frame 0 and t 0, with its own beats and actions, and the sink is told which shot each picture is", async () => {
    const shotOf: number[] = [];
    const { cam } = camera({ sink: async (_png, shot) => void shotOf.push(shot) });
    cam.clip("first", "First");
    await cam.hold(2);
    cam.beat("one").act({ do: "click", who: "x", words: "Click x" });
    await cam.hold(1);
    await cam.unfilmed(() => cam.hold(5));
    cam.clip("second");
    await cam.hold(1);
    cam.beat("two");
    await cam.hold(1);
    expect(cam.shots.map((s) => [s.named, s.rows.map((r) => [r.frame, r.t]), s.beats, s.actions.map((a) => [a.frame, a.words])])).toEqual([
      [{ name: "first", title: "First" }, [[0, 0], [1, 0.033], [2, 0.067]], [{ name: "one", frame: 2 }], [[2, "Click x"]]],
      [{ name: "second" }, [[0, 0], [1, 0.033]], [{ name: "two", frame: 1 }], []],
    ]);
    expect(shotOf).toEqual([0, 0, 0, 1, 1]);
    expect(cam.frame).toBe(2);
  });

  it("names the shot it is filming, never cuts, while that shot has no clip yet or no frames of its own", async () => {
    const { cam } = camera();
    cam.clip("a");
    cam.clip("b", "B");
    await cam.hold(1);
    expect(cam.shots.map((s) => [s.named, s.rows.length])).toEqual([[{ name: "b", title: "B" }, 1]]);
    const late = camera();
    await late.cam.hold(1);
    late.cam.clip("c");
    await late.cam.hold(1);
    expect(late.cam.shots.map((s) => [s.named, s.rows.length])).toEqual([[{ name: "c" }, 2]]);
  });
});
