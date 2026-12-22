import type { Locator, Page, Request } from "playwright-core";
import type { ActionLanding, Camera, CameraLanding, Point, Target, WebDataRow } from "@homestudio/contract/browser";

export const FPS = 30;
/** A frame that takes longer than this fails the film: something in the page is stuck. */
const FRAME_MS = 30_000;
/** How long a frame waits, on the real clock, for the page's requests to land before it's filmed. */
const QUIET_MS = 5_000;

export class FilmCancelled extends Error {
  constructor() {
    super("The film was cancelled.");
  }
}

/** The film ran past a limit: `until` past its frames, or one frame past `FRAME_MS`. */
export class FilmTimeout extends Error {}

export interface CameraOptions {
  /** Device px per CSS px: regions are written in shot px. */
  scale: number;
  /** The recipe's `read`, as its source, or null. */
  read: string | null;
  /** The recipe's `regions`, as its source, or null. */
  regions: string | null;
  /** Takes each filmed frame's PNG, in order, with the shot it belongs to: 0, then 1 after the first cut of a take, and so on. */
  sink(png: Buffer, shot: number): Promise<void>;
  /** After each filmed frame, with how many the film has now, every shot of a take counted. */
  onFrame?(frames: number): void;
  /** True once the film should stop; checked before every frame. */
  cancelled?(): boolean;
}

/** A function's source as an expression that evaluates to it: `read() {…}` (a method) as well as `() => …` or `function () {…}`. */
export function asExpression(source: string): string {
  const s = source.trim();
  if (/^(async\s+)?(function\b|\(|[A-Za-z_$][\w$]*\s*=>)/.test(s)) return `(${s})`;
  return `Object.values({ ${s} })[0]`;
}

/** One shot a film made: the clip it films, its rows, its beats, its actions and its camera actions. A take makes one per clip. */
export interface FilmedShot {
  named: { name: string; title?: string } | null;
  rows: WebDataRow[];
  beats: { name: string; frame: number }[];
  actions: ({ frame: number } & ActionLanding)[];
  camera: Filmed[];
}

/** A camera action filmed into the picture, with the frame it began and its words. */
export type Filmed = { frame: number; words: string } & Omit<CameraLanding, "words">;

/** A camera action's words when the recipe gives none: "frame button, close". */
export const cameraWords = (a: CameraLanding): string => `${a.do}${a.who ? ` ${a.who}` : ""}${a.size !== undefined ? `, ${a.size}` : ""}`;

/** In-out cubic: how far along a move is at `x` of its frames, 0 to 1. */
export const ease = (x: number) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
const RESERVED = new Set(["frame", "t", "speed", "pointer", "regions", "beat", "note", "action", "action_key", "camera", "camera_key"]);

/**
 * The frame-locked camera: page time stands still
 * between frames, and each frame steps it by 1/30 s in whole milliseconds (33, 34, 33), seeks the
 * page's animations to it, runs its queued rAF callbacks once, waits for its requests to land,
 * reads its data row and screenshots it. Row N and frame N are two reads of one paused page.
 *
 * Naming a second clip cuts (a take): `rows`, `beats`, `actions` and `named` are always the shot
 * being filmed, and `shots` every shot so far, the cut ones first.
 */
export class FrameCamera implements Camera {
  rows: WebDataRow[] = [];
  beats: { name: string; frame: number }[] = [];
  /** Each action that landed, with its frame. */
  actions: ({ frame: number } & ActionLanding)[] = [];
  /** Each camera action filmed into the picture, with the frame it began. */
  camera: Filmed[] = [];
  /** The clip this shot films, once the recipe names it. */
  named: { name: string; title?: string } | null = null;
  /** The shots a later clip cut off, in order. */
  private readonly cut: FilmedShot[] = [];
  /** Page time at this shot's first row, in whole ms: each row's `t` is from there. */
  private shotStart = 0;
  /** Frames filmed, every shot counted. */
  private filmed = 0;
  /** Frames stepped since the camera opened, filmed or not: a filming page's waits count from it. */
  private stepped = 0;
  private readonly measured = new Map<string, Locator>();
  private pendingAction: ActionLanding | null = null;
  private pendingCamera: CameraLanding | null = null;
  private filming = true;
  private opened = false;
  private speed = 1;
  /** Page time since the camera opened, in ms, unrounded; the clock is stepped by its rounded differences. */
  private elapsed = 0;
  private pointer = { x: 0, y: 0, down: false };
  private pendingBeat: string | null = null;
  private pendingNote: string | null = null;
  private readonly inFlight = new Map<Request, number>();
  private readonly sample: string;

  constructor(
    readonly page: Page,
    private readonly options: CameraOptions,
  ) {
    const read = options.read ? asExpression(options.read) : "null";
    const regions = options.regions ? asExpression(options.regions) : "null";
    // tsx names a module's functions with an `__name` helper (`__name2` when that's taken) that
    // the page doesn't have: give the recipe's source its own.
    const helpers = [...new Set(`${read} ${regions}`.match(/\b__name\d*\b/g) ?? [])];
    // One round trip a frame for the row: the recipe's fields and its boxes in shot px.
    this.sample = `(async () => {
      ${helpers.map((h) => `const ${h} = (f) => f;`).join(" ")}
      const read = ${read};
      const regions = ${regions};
      const fields = read ? await read() : {};
      let boxes = null;
      if (regions) {
        boxes = {};
        for (const [name, el] of Object.entries(regions() || {})) {
          const r = el && el.getBoundingClientRect ? el.getBoundingClientRect() : null;
          boxes[name] = r && r.width > 0 && r.height > 0 ? [r.x, r.y, r.width, r.height].map((v) => Math.round(v * ${options.scale})) : null;
        }
      }
      return { fields: fields || {}, regions: boxes };
    })()`;
    page.on("request", (r) => this.inFlight.set(r, Date.now()));
    const done = (r: Request) => this.inFlight.delete(r);
    page.on("requestfinished", done);
    page.on("requestfailed", done);
  }

  get frame(): number {
    return this.rows.length;
  }

  /** Frames stepped since the camera opened, filmed or not (`unfilmed`). */
  get steps(): number {
    return this.stepped;
  }

  /** Every shot filmed so far: the ones a later clip cut off, then the one being filmed. */
  get shots(): FilmedShot[] {
    return [...this.cut, { named: this.named, rows: this.rows, beats: this.beats, actions: this.actions, camera: this.camera }];
  }

  /** Pauses page time where it is and takes over rAF and the page's animations. The pointer starts in the middle. */
  async open(): Promise<void> {
    // The clock runs until it pauses, and pausing must be ahead of it: a little ahead, and again if it got there first.
    for (let ahead = 20; ; ahead *= 4) {
      const now = await this.page.evaluate(() => Date.now());
      try {
        await this.page.clock.pauseAt(now + ahead);
        break;
      } catch (error) {
        if (ahead > 2000 || !/to the past/.test(String(error))) throw error;
      }
    }
    const size = this.page.viewportSize() ?? { width: 1280, height: 720 };
    this.pointer = { x: Math.round(size.width / 2), y: Math.round(size.height / 2), down: false };
    await this.page.mouse.move(this.pointer.x, this.pointer.y);
    await this.page.evaluate(() => (window as unknown as { __homestudio: { open(): void } }).__homestudio.open());
    // rAF callbacks asked for before the camera opened sit on the clock's 16 ms grid: let them
    // run once, so from the first frame on every callback waits for a frame.
    await this.page.clock.runFor(16);
  }

  async hold(frames: number): Promise<void> {
    for (let i = 0; i < frames; i++) await this.shoot();
  }

  async until(done: () => boolean | Promise<boolean>, options: { max?: number } = {}): Promise<number> {
    const max = options.max ?? 450;
    let filmed = 0;
    while (!(await done())) {
      if (filmed >= max) throw new FilmTimeout(`What the recipe waited for didn't happen within ${max} frames.`);
      await this.shoot();
      filmed++;
    }
    return filmed;
  }

  async moveTo(target: Target, options: { frames?: number } = {}): Promise<void> {
    const frames = Math.max(1, options.frames ?? 18);
    await this.until(async () => (await this.where(target)) !== null);
    const from = { x: this.pointer.x, y: this.pointer.y };
    for (let i = 1; i <= frames; i++) {
      // Followed every frame, so a target that moves is still where the pointer lands.
      const to = (await this.where(target)) ?? from;
      const k = ease(i / frames);
      await this.point(from.x + (to.x - from.x) * k, from.y + (to.y - from.y) * k);
      await this.shoot();
    }
  }

  async click(options: { after?: number; button?: "left" | "right"; count?: 1 | 2 } = {}): Promise<void> {
    const after = options.after ?? 12;
    this.press_(true);
    await this.page.mouse.click(this.pointer.x, this.pointer.y, { button: options.button ?? "left", clickCount: options.count ?? 1 });
    // The press shows for a few frames, then the pointer lifts.
    const pressed = Math.min(after, 3);
    await this.hold(pressed);
    this.press_(false);
    await this.hold(after - pressed);
  }

  async drag(to: Target | Point[], options: { frames?: number } = {}): Promise<void> {
    await this.page.mouse.down();
    this.press_(true);
    try {
      if (Array.isArray(to)) await this.along(to, Math.max(1, options.frames ?? 18));
      else await this.moveTo(to, options);
    } finally {
      await this.page.mouse.up();
      this.press_(false);
    }
  }

  /** Presses a button at the pointer and keeps it pressed, as a helper's `page.mouse.down()` does, across whatever it films next. */
  async down(options: { button?: "left" | "right" | "middle" } = {}): Promise<void> {
    await this.page.mouse.down({ button: options.button ?? "left" });
    this.press_(true);
  }

  /** Lets go of the button `down` pressed. */
  async up(options: { button?: "left" | "right" | "middle" } = {}): Promise<void> {
    await this.page.mouse.up({ button: options.button ?? "left" });
    this.press_(false);
  }

  /**
   * Shows a press at the pointer, as `click` does, without pressing anything on the page: for an
   * action done by other means (a field focused and filled, a command), so the picture still shows
   * a click. Films `after` frames (default 12), the first few of them pressed.
   */
  async showPress(options: { after?: number } = {}): Promise<void> {
    const after = options.after ?? 12;
    const pressed = Math.min(after, 3);
    this.press_(true);
    await this.hold(pressed);
    this.press_(false);
    await this.hold(after - pressed);
  }

  async type(text: string, options: { perKey?: number } = {}): Promise<void> {
    for (const ch of text) {
      await this.page.keyboard.type(ch);
      await this.hold(options.perKey ?? 2);
    }
  }

  async press(key: string, options: { after?: number } = {}): Promise<void> {
    await this.page.keyboard.press(key);
    await this.hold(options.after ?? 6);
  }

  async scroll(dy: number, options: { frames?: number } = {}): Promise<void> {
    const frames = Math.max(1, options.frames ?? 18);
    let done = 0;
    for (let i = 1; i <= frames; i++) {
      const to = Math.round(dy * ease(i / frames));
      if (to !== done) await this.page.mouse.wheel(0, to - done);
      done = to;
      await this.shoot();
    }
  }

  async slow(factor: number, run: () => Promise<void>): Promise<void> {
    if (!(factor >= 1)) throw new Error(`slow takes a factor of at least 1, not ${factor}.`);
    const before = this.speed;
    this.speed = 1 / factor;
    try {
      await run();
    } finally {
      this.speed = before;
    }
  }

  async unfilmed(run: () => Promise<void>): Promise<void> {
    const before = this.filming;
    this.filming = false;
    try {
      await run();
    } finally {
      this.filming = before;
    }
  }

  beat(name: string): Camera {
    this.pendingBeat = name;
    return this;
  }

  note(text: string): Camera {
    this.pendingNote = text;
    return this;
  }

  act(action: ActionLanding): Camera {
    this.pendingAction = action;
    return this;
  }

  cameraAction(action: CameraLanding): Camera {
    this.pendingCamera = action;
    return this;
  }

  region(name: string, target: Locator, options: { acted?: boolean } = {}): Camera {
    // Unfilmed (a setup) there is no row to measure on and no action landing here.
    if (options.acted && !this.filming) return this;
    this.measured.set(name, target);
    const landed = options.acted ? (this.pendingAction ?? this.actions.at(-1)) : undefined;
    if (landed && !landed.region) landed.region = name;
    return this;
  }

  clip(name: string, title?: string): Camera {
    // A shot with a clip and frames of its own ends here; otherwise the clip names the shot being filmed.
    if (this.named && this.rows.length) {
      this.cut.push({ named: this.named, rows: this.rows, beats: this.beats, actions: this.actions, camera: this.camera });
      this.rows = [];
      this.beats = [];
      this.actions = [];
      this.camera = [];
      this.measured.clear();
    }
    this.named = title ? { name, title } : { name };
    return this;
  }

  /** Eases the pointer along a path, through each point in turn, over `frames` frames: one ease over its whole length. */
  private async along(path: Point[], frames: number): Promise<void> {
    const points = [{ x: this.pointer.x, y: this.pointer.y }, ...path];
    const lengths = points.slice(1).map((p, i) => Math.hypot(p.x - points[i]!.x, p.y - points[i]!.y));
    const total = lengths.reduce((s, l) => s + l, 0);
    for (let i = 1; i <= frames; i++) {
      let left = total * ease(i / frames);
      let at = points.at(-1)!;
      for (const [j, l] of lengths.entries()) {
        if (left <= l && l > 0) {
          const [a, b] = [points[j]!, points[j + 1]!];
          at = { x: a.x + ((b.x - a.x) * left) / l, y: a.y + ((b.y - a.y) * left) / l };
          break;
        }
        left -= l;
      }
      await this.point(at.x, at.y);
      await this.shoot();
    }
  }

  /** One frame: page time steps, the page settles, and (filming) its row is read and its picture taken. */
  private async shoot(): Promise<void> {
    if (this.options.cancelled?.()) throw new FilmCancelled();
    let timer: NodeJS.Timeout | undefined;
    const limit = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new FilmTimeout(`Frame ${this.frame} took longer than ${FRAME_MS / 1000} s.`)), FRAME_MS);
    });
    try {
      await Promise.race([this.step(), limit]);
      this.stepped++;
    } finally {
      clearTimeout(timer);
    }
  }

  private async step(): Promise<void> {
    // The first frame filmed is the page as the camera found it.
    if (this.opened) {
      const before = Math.round(this.elapsed);
      this.elapsed += (1000 / FPS) * this.speed;
      const delta = Math.round(this.elapsed) - before;
      await this.page.evaluate(() => (window as unknown as { __homestudio: { animate(): void } }).__homestudio.animate());
      if (delta > 0) await this.page.clock.runFor(delta);
    }
    this.opened = true;
    await this.quiet();
    await this.page.evaluate(() => {
      const hs = (window as unknown as { __homestudio: { animate(): void; paint(): void } }).__homestudio;
      hs.animate();
      hs.paint();
      hs.animate();
    });
    if (!this.filming) return;

    // The picture first: taking it draws a frame, which lands what the compositor still held (a
    // wheel's scroll), so the row read after it is of the page in the picture.
    const png = await this.page.screenshot({ type: "png", scale: "device", caret: "initial" });
    const sampled = (await this.page.evaluate(this.sample)) as { fields: Record<string, unknown>; regions: WebDataRow["regions"] | null };
    if (this.measured.size) sampled.regions = { ...sampled.regions, ...(await this.measure()) };
    await this.options.sink(png, this.cut.length);
    const frame = this.rows.length;
    if (frame === 0) this.shotStart = Math.round(this.elapsed);
    const scale = this.options.scale;
    const pointer = { x: Math.round(this.pointer.x * scale * 10) / 10, y: Math.round(this.pointer.y * scale * 10) / 10, down: this.pointer.down };
    const row: WebDataRow = { frame, t: (Math.round(this.elapsed) - this.shotStart) / 1000, speed: this.speed, pointer };
    if (sampled.regions) row.regions = sampled.regions;
    if (this.pendingBeat !== null) {
      row.beat = this.pendingBeat;
      this.beats.push({ name: this.pendingBeat, frame });
    }
    if (this.pendingNote !== null) row.note = this.pendingNote;
    if (this.pendingAction !== null) {
      row.action = this.pendingAction.words;
      row.action_key = `${this.pendingAction.do}:${this.pendingAction.who}`;
      this.actions.push({ frame, ...this.pendingAction });
    }
    if (this.pendingCamera !== null) {
      const { words, ...landing } = this.pendingCamera;
      row.camera = words || cameraWords(landing);
      row.camera_key = landing.who ? `${landing.do}:${landing.who}` : landing.do;
      this.camera.push({ frame, ...landing, words: row.camera });
    }
    this.pendingBeat = this.pendingNote = null;
    this.pendingAction = null;
    this.pendingCamera = null;
    for (const [k, v] of Object.entries(sampled.fields)) if (!RESERVED.has(k)) row[k] = v;
    this.rows.push(row);
    this.options.onFrame?.(++this.filmed);
  }

  /**
   * Waits, on the real clock, until no request the page started in the last few seconds is in
   * flight (a long poll isn't waited on forever), then lets one real task run so the app commits
   * what the responses changed: its own timers are on the paused clock.
   */
  private async quiet(): Promise<void> {
    const until = Date.now() + QUIET_MS;
    for (;;) {
      const now = Date.now();
      const pending = [...this.inFlight.values()].some((started) => now - started < QUIET_MS);
      if (!pending || now >= until) break;
      await new Promise((r) => setTimeout(r, 10));
    }
    await this.page.evaluate(() => new Promise<void>((resolve) => {
      const channel = new MessageChannel();
      channel.port1.onmessage = () => resolve();
      channel.port2.postMessage(0);
    }));
  }

  private async point(x: number, y: number): Promise<void> {
    this.pointer.x = Math.round(x * 10) / 10;
    this.pointer.y = Math.round(y * 10) / 10;
    await this.page.mouse.move(this.pointer.x, this.pointer.y);
  }

  /** The pointer pressed or not, as the data track's next rows say; the picture draws none. */
  private press_(down: boolean): void {
    this.pointer.down = down;
  }

  /** The boxes `region` named, in shot px, each null while it isn't on the page; read without waiting for any of them. */
  private async measure(): Promise<NonNullable<WebDataRow["regions"]>> {
    const boxes: NonNullable<WebDataRow["regions"]> = {};
    // Concurrently: one round trip a region is one a frame each, and a helper's clicks make dozens of regions.
    await Promise.all([...this.measured].map(async ([name, locator]) => {
      const r = await locator.first().evaluateAll((els) => {
        const b = els[0]?.getBoundingClientRect();
        return b && b.width > 0 && b.height > 0 ? [b.x, b.y, b.width, b.height] : null;
      });
      boxes[name] = r ? (r.map((v) => Math.round(v * this.options.scale)) as [number, number, number, number]) : null;
    }));
    return boxes;
  }

  /** Where a target is now, in CSS px, or null while it isn't on the page. */
  private async where(target: Target): Promise<Point | null> {
    if ("x" in target && "y" in target && typeof target.x === "number") return { x: target.x, y: target.y };
    // A Locator has a `locator` method of its own, so `at` is what marks the share-of-its-box form.
    const { locator, at } = "at" in target ? target : { locator: target as Exclude<Target, Point | { at: unknown }>, at: { x: 0.5, y: 0.5 } };
    if ((await locator.count()) === 0) return null;
    const box = await locator.first().boundingBox({ timeout: 1000 }).catch(() => null);
    return box ? { x: box.x + box.width * at.x, y: box.y + box.height * at.y } : null;
  }
}
