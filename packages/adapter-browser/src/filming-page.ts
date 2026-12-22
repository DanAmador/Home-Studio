import type { Frame, Locator, Page } from "playwright-core";
import type { Camera, Point, Target } from "@homestudio/contract/browser";
import { FilmTimeout } from "./camera";

/**
 * The filming page: a Playwright `Page` that films
 * what a producer's own Playwright code does with it, so a test helper written for the app's e2e
 * suite (`await page.getByRole("button").click(); await expect(toast).toBeVisible()`) is filmed as it
 * is, unchanged, the same on every film.
 *
 * - Its locators' actions go through the camera: the pointer eases to the locator, then clicks
 *   (`click`, `dblclick`, `tap`, `check`), presses (`dragTo`, `page.mouse`), or shows a press while
 *   the field is focused and typed into at the house's pace (`fill`, `pressSequentially`).
 * - Its waits film frames until they hold, checked once a frame: `locator.waitFor`, `expect(…)` from
 *   `@playwright/test` (which asks the locator's `_expect`), `waitForLoadState`, `waitForURL`,
 *   `waitForSelector`. A wait on an event (`waitForResponse`, `waitForRequest`, `waitForEvent`,
 *   `waitForFunction`, a navigation) films frames until it settles, letting whatever the helper
 *   starts beside it (`Promise.all([waitForResponse, click])`) film first.
 * - `waitForTimeout(ms)` holds `ms` of page time, in whole frames.
 * - An `evaluate` that waits on the page's own time (a frame, a timer: main's `dragOnCanvas` awaits
 *   `requestAnimationFrame` between its press and its move) films frames until it settles.
 * - Everything else (reads such as `count`, `textContent`, an `evaluate` that reads) goes to the real page as it is.
 *
 * Page time stands still between frames, so every wait is counted in frames of page time, never in
 * real time: a timeout of 5000 ms is 150 frames. One camera films one thing at a time: the filming
 * page queues what its helper starts, and a wait steps aside for anything queued behind it.
 */

/** What the filming page needs of the camera, past the recipe's `Camera`: the browser adapter's `FrameCamera` is one. */
export interface FilmingCamera extends Camera {
  /** Frames stepped since the camera opened, filmed or not. */
  readonly steps: number;
  down(options?: { button?: "left" | "right" | "middle" }): Promise<void>;
  up(options?: { button?: "left" | "right" | "middle" }): Promise<void>;
  showPress(options?: { after?: number }): Promise<void>;
}

/** The pacing a filming page acts at, in frames: the house's (`HOUSE_PACING`), unless the caller gives its own. */
export interface FilmingPacing {
  move: number;
  click: number;
  perKey: number;
  press: number;
  scroll: number;
}

const HOUSE: FilmingPacing = { move: 18, click: 12, perKey: 2, press: 6, scroll: 18 };
const FPS = 30;
/** A wait with no timeout of its own films at most this many frames (15 s of page time) before it fails the film. */
const MAX_FRAMES = 450;
/** How long one check of an `expect` may take, in real ms, while page time stands still. */
const CHECK_MS = 50;
/** Inputs typing can't fill: they're set at once, as Playwright's `fill` sets them. */
const SET_AT_ONCE = new Set(["date", "time", "datetime-local", "month", "week", "color", "range", "file"]);

/** A timeout in ms as frames of page time; none, the default; 0 (Playwright's "no timeout"), as good as none. */
const framesOf = (ms: unknown, fallback = MAX_FRAMES): number =>
  typeof ms !== "number" ? fallback : ms <= 0 ? 60 * 60 * FPS : Math.max(1, Math.ceil((ms * FPS) / 1000));
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
/** What makes an `evaluate` wait on page time: a function is serialised, so its own source holds every frame or timer it can wait on. */
const WAITS_ON_PAGE_TIME = /requestAnimationFrame|setTimeout|setInterval/;
/** `step:4` as a region's name: `step-4`. */
export const regionName = (who: string) => who.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "");
const isPlain = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && Object.getPrototypeOf(v) === Object.prototype;

type Kind = "page" | "frame" | "locator" | "frameLocator" | "mouse" | "keyboard";
type Real = object & Record<PropertyKey, unknown>;
type State = "attached" | "detached" | "visible" | "hidden";

const pages = new WeakMap<Camera, Page>();

/**
 * The camera's filming page: one per camera, so everything a film's helpers do on it shares one
 * queue. Pass `pacing` to act at a recipe's own pace; the first call's pacing is kept.
 */
export function filmingPage(camera: FilmingCamera, pacing: Partial<FilmingPacing> = {}): Page {
  let page = pages.get(camera);
  if (!page) {
    page = new Filming(camera, { ...HOUSE, ...pacing }).page;
    pages.set(camera, page);
  }
  return page;
}

/** True when `value` is a filming page's proxy of a page, frame or locator. */
export const isFilming = (value: unknown): boolean => typeof value === "object" && value !== null && targets.has(value);
/** The real Playwright object under a filming page's proxy, or `value` itself. */
export const realOf = <T>(value: T): T => (typeof value === "object" && value !== null && targets.has(value) ? (targets.get(value) as T) : value);
const targets = new WeakMap<object, object>();

/** The name the page gives a locator's element, as it is now: its aria-label, else what labels it, else its text (or an image's alt, its title, an input's placeholder). Null while it isn't there. */
export const nameOfLocator = (locator: Locator): Promise<string | null> =>
  locator.first().evaluateAll((els) => {
    const el = els[0] as HTMLElement | undefined;
    if (!el) return null;
    const text = (e: Element | null | undefined) => ((e as HTMLElement | null)?.innerText ?? e?.textContent ?? "").trim();
    const labelledBy = (el.getAttribute("aria-labelledby") ?? "").split(/\s+/).filter(Boolean).map((id) => text(document.getElementById(id))).join(" ");
    const labels = "labels" in el ? [...((el as HTMLInputElement).labels ?? [])].map(text).join(" ") : "";
    const candidates = [el.getAttribute("aria-label"), labelledBy, labels, text(el), el.getAttribute("alt"), el.getAttribute("title"), el.getAttribute("placeholder")];
    return candidates.map((c) => c?.trim() ?? "").find(Boolean) ?? null;
  });

class Filming {
  readonly page: Page;
  private readonly real: Page;
  private readonly proxies = new WeakMap<object, object>();
  private readonly jobs: (() => Promise<void>)[] = [];
  /** The region each locator clicked on is measured as, by the locator's selector. */
  private readonly controls = new Map<string, string>();
  private running = false;

  constructor(
    private readonly camera: FilmingCamera,
    private readonly pacing: FilmingPacing,
  ) {
    this.real = camera.page;
    this.page = this.wrap(this.real) as Page;
  }

  // ---- the queue: one thing films at a time

  /** Runs `op` once everything queued before it has filmed. */
  private film<T>(op: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.jobs.push(() => op().then(resolve, reject));
      void this.drain();
    });
  }

  private async drain(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      while (this.jobs.length) await this.jobs.shift()!();
    } finally {
      this.running = false;
    }
  }

  /**
   * Films a frame at a time until `promise` settles, then answers as it did. It checks only once a
   * frame has stepped since it began (a response already on its way lands on that frame, every
   * time), and steps aside while anything else is queued (the click that makes the response).
   */
  private async settle<T>(promise: Promise<T>, max: number, what: string): Promise<T> {
    let done = false;
    promise.then(
      () => (done = true),
      () => (done = true),
    );
    const from = this.camera.steps;
    let spent = 0;
    for (;;) {
      const state = await this.film(async () => {
        await tick();
        if (done && this.camera.steps > from) return "done";
        if (this.jobs.length) return "again";
        if (spent >= max) throw new FilmTimeout(`${what} didn't happen within ${max} frames.`);
        await this.camera.hold(1);
        spent++;
        return "again";
      });
      if (state === "done") return promise;
      // Let what's queued go first, then look again.
      await tick();
    }
  }

  /** Films frames until `holds` is true, checked before each one; fails the film after `max`. Call it inside a queued job. */
  private async until(holds: () => Promise<boolean>, max: number, what: string): Promise<void> {
    try {
      await this.camera.until(holds, { max });
    } catch (error) {
      throw error instanceof FilmTimeout ? new FilmTimeout(`${what} within ${max} frames.`) : error;
    }
  }

  // ---- proxies

  private kindOf(value: object): Kind | null {
    const v = value as Real;
    if (value === this.real) return "page";
    if (value === this.real.mouse) return "mouse";
    if (value === this.real.keyboard) return "keyboard";
    if (v._apiName === "Locator") return "locator";
    if (v._apiName === "Page") return null;
    if ("_frameSelector" in v && typeof v.owner === "function") return "frameLocator";
    if (typeof v.childFrames === "function" && typeof v.parentFrame === "function") return "frame";
    return null;
  }

  /** A page, frame or locator as the filming page hands it out; a promise or array of them, likewise; anything else as it is. */
  wrap(value: unknown): unknown {
    if (typeof value !== "object" || value === null) return value;
    if (value instanceof Promise) return value.then((v) => this.wrap(v));
    if (Array.isArray(value)) return value.map((v) => this.wrap(v));
    const known = this.proxies.get(value);
    if (known) return known;
    const kind = this.kindOf(value);
    if (!kind) return value;
    const overrides = this.overrides(kind, value as Real);
    const proxy = new Proxy(value as Real, {
      get: (target, prop) => {
        if (typeof prop === "string" && prop in overrides) return overrides[prop];
        const v = Reflect.get(target, prop, target);
        // Playwright's own fields (`_frame`, `_selector`) stay as they are: its code reads them.
        if (typeof prop !== "string" || prop.startsWith("_")) return typeof v === "function" ? v.bind(target) : v;
        if (typeof v !== "function") return this.wrap(v);
        return (...args: unknown[]) => this.wrap((v as (...a: unknown[]) => unknown).apply(target, args.map(unwrap)));
      },
    });
    this.proxies.set(value, proxy);
    targets.set(proxy, value);
    return proxy;
  }

  private overrides(kind: Kind, real: Real): Record<string, unknown> {
    switch (kind) {
      case "locator":
        return { ...this.locatorActions(real as unknown as Locator), ...this.evaluations(real) };
      case "page":
      case "frame":
        return { ...this.pageWaits(real as unknown as Page | Frame, kind), ...this.evaluations(real) };
      case "mouse":
        return this.mouseActions();
      case "keyboard":
        return this.keyboardActions(real as unknown as Page["keyboard"]);
      default:
        return {};
    }
  }

  /** `evaluate` and `evaluateHandle`: as they are, unless the function waits on page time, which stands still until a frame is filmed. */
  private evaluations(real: Real): Record<string, unknown> {
    const filmed = (name: string) => (...args: unknown[]) => {
      const promise = (real[name] as (...a: unknown[]) => Promise<unknown>).apply(real, args.map(unwrap));
      if (!WAITS_ON_PAGE_TIME.test(String(args[0]))) return promise;
      promise.catch(() => undefined);
      return this.settle(promise, MAX_FRAMES, `${name} of ${String(args[0]).slice(0, 60)}`);
    };
    return { evaluate: filmed("evaluate"), evaluateHandle: filmed("evaluateHandle") };
  }

  // ---- locators: actions through the camera, waits in frames

  /** Films frames until the locator's first element is there, visible and (`enabled`) enabled, as Playwright's actionability asks. */
  private ready(locator: Locator, options: { enabled?: boolean; timeout?: unknown } = {}): Promise<void> {
    const first = locator.first();
    return this.until(
      async () => (await locator.count()) > 0 && (await first.isVisible()) && (!options.enabled || (await first.isEnabled({ timeout: 1000 }).catch(() => false))),
      framesOf(options.timeout),
      `${String(locator)} wasn't there to act on`,
    );
  }

  /**
   * A click's control, measured from now on as a region named by its words (`annotation-button`; a second
   * control of the same words, `-2`), so the camera can frame what a helper clicked: the first one a
   * click of an action lands is that action's region.
   */
  private async clicked(locator: Locator): Promise<void> {
    const key = String(locator);
    let name = this.controls.get(key);
    if (!name) {
      const base = regionName((await nameOfLocator(locator).catch(() => null)) ?? "").slice(0, 40) || "control";
      const taken = new Set(this.controls.values());
      name = base;
      for (let n = 2; taken.has(name); n++) name = `${base}-${n}`;
      this.controls.set(key, name);
    }
    this.camera.region(name, locator, { acted: true });
  }

  /** The pointer's target on a locator: its first element's centre, or `position` (CSS px from its top left) as a share of its box. */
  private async targetOf(locator: Locator, position?: Point): Promise<Target> {
    const first = locator.first();
    await first.scrollIntoViewIfNeeded({ timeout: 1000 }).catch(() => undefined);
    if (!position) return first;
    const box = await first.boundingBox({ timeout: 1000 });
    return box && box.width > 0 && box.height > 0 ? { locator: first, at: { x: position.x / box.width, y: position.y / box.height } } : first;
  }

  private stateHolds(locator: Locator, state: State): () => Promise<boolean> {
    return async () => {
      const count = await locator.count();
      if (state === "attached") return count > 0;
      if (state === "detached") return count === 0;
      const visible = count > 0 && (await locator.first().isVisible());
      return state === "visible" ? visible : !visible;
    };
  }

  private locatorActions(locator: Locator): Record<string, unknown> {
    const { camera, pacing } = this;
    type ClickOptions = { button?: "left" | "right" | "middle"; clickCount?: number; position?: Point; modifiers?: string[]; trial?: boolean; timeout?: number };
    const click = (count: 1 | 2) => (options: ClickOptions = {}) =>
      this.film(async () => {
        await this.ready(locator, { enabled: true, timeout: options.timeout });
        if (!options.trial) await this.clicked(locator);
        await camera.moveTo(await this.targetOf(locator, options.position), { frames: pacing.move });
        if (options.trial) return;
        for (const m of options.modifiers ?? []) await this.real.keyboard.down(m);
        await camera.click({ after: pacing.click, button: options.button === "right" ? "right" : "left", count: (options.clickCount ?? count) >= 2 ? 2 : 1 });
        for (const m of [...(options.modifiers ?? [])].reverse()) await this.real.keyboard.up(m);
      });
    const setChecked = (checked: boolean, options: ClickOptions = {}) =>
      this.film(async () => {
        await this.ready(locator, { enabled: true, timeout: options.timeout });
        if ((await locator.first().isChecked()) === checked) return;
        if (!options.trial) await this.clicked(locator);
        await camera.moveTo(await this.targetOf(locator, options.position), { frames: pacing.move });
        if (!options.trial) await camera.click({ after: pacing.click });
      });
    /** The pointer goes to the field and shows a press while it's focused: what a person does before typing. */
    const focus = async (timeout: unknown) => {
      await this.ready(locator, { enabled: true, timeout });
      await camera.moveTo(await this.targetOf(locator), { frames: pacing.move });
      await locator.first().focus();
      await camera.showPress({ after: Math.min(3, pacing.click) });
    };
    const typed = (text: string) => camera.type(text, { perKey: pacing.perKey });
    return {
      click: click(1),
      dblclick: click(2),
      tap: click(1),
      check: (options?: ClickOptions) => setChecked(true, options),
      uncheck: (options?: ClickOptions) => setChecked(false, options),
      setChecked: (checked: boolean, options?: ClickOptions) => setChecked(checked, options),
      hover: (options: { position?: Point; timeout?: number; trial?: boolean } = {}) =>
        this.film(async () => {
          await this.ready(locator, { timeout: options.timeout });
          await camera.moveTo(await this.targetOf(locator, options.position), { frames: pacing.move });
        }),
      fill: (value: string, options: { timeout?: number } = {}) =>
        this.film(async () => {
          await focus(options.timeout);
          const first = locator.first();
          const type = await first.evaluate((el) => (el instanceof HTMLInputElement ? el.type : ""));
          if (SET_AT_ONCE.has(type)) {
            await first.fill(value);
            await camera.hold(pacing.perKey);
            return;
          }
          await first.fill("");
          await typed(value);
        }),
      clear: (options: { timeout?: number } = {}) =>
        this.film(async () => {
          await focus(options.timeout);
          await locator.first().fill("");
        }),
      pressSequentially: (text: string, options: { timeout?: number } = {}) =>
        this.film(async () => {
          await focus(options.timeout);
          await typed(text);
        }),
      type: (text: string, options: { timeout?: number } = {}) =>
        this.film(async () => {
          await focus(options.timeout);
          await typed(text);
        }),
      press: (key: string, options: { timeout?: number } = {}) =>
        this.film(async () => {
          await this.until(this.stateHolds(locator, "attached"), framesOf(options.timeout), `${String(locator)} wasn't there to press ${key} in`);
          await locator.first().focus();
          await camera.press(key, { after: pacing.press });
        }),
      selectOption: (values: unknown, options: { timeout?: number } = {}) =>
        this.film(async () => {
          await this.ready(locator, { enabled: true, timeout: options.timeout });
          await camera.moveTo(await this.targetOf(locator), { frames: pacing.move });
          const pressed = Math.min(3, pacing.click);
          await camera.showPress({ after: pressed });
          const chosen = await locator.first().selectOption(unwrap(values) as Parameters<Locator["selectOption"]>[0]);
          await camera.hold(pacing.click - pressed);
          return chosen;
        }),
      dragTo: (to: Locator, options: { sourcePosition?: Point; targetPosition?: Point; timeout?: number } = {}) =>
        this.film(async () => {
          await this.ready(locator, { timeout: options.timeout });
          await camera.moveTo(await this.targetOf(locator, options.sourcePosition), { frames: pacing.move });
          const target = realOf(to);
          await this.ready(target, { timeout: options.timeout });
          await camera.drag(await this.targetOf(target, options.targetPosition), { frames: pacing.move });
        }),
      waitFor: (options: { state?: State; timeout?: number } = {}) => {
        const state = options.state ?? "visible";
        return this.film(() => this.until(this.stateHolds(locator, state), framesOf(options.timeout), `${String(locator)} wasn't ${state}`));
      },
      // `expect(locator)` from @playwright/test asks this; it's checked once a frame, its timeout in page time.
      _expect: (expression: string, options: Record<string, unknown>) => this.expectOn(locator as unknown as Real, expression, options),
    };
  }

  /**
   * One Playwright assertion, checked once a frame: `expect(…).toBeVisible()` and the rest, which ask
   * a locator's (or a frame's) `_expect`. Each check is Playwright's own, given a moment of real time
   * on a page whose time stands still; its timeout is frames of page time.
   */
  private async expectOn(real: Real, expression: string, options: Record<string, unknown>): Promise<unknown> {
    const check = real._expect as (e: string, o: Record<string, unknown>) => Promise<{ matches: boolean }>;
    const max = framesOf(options.timeout, 5 * FPS);
    let last: { matches: boolean } | null = null;
    await this.film(async () => {
      for (let filmed = 0; ; filmed++) {
        last = await check.call(real, expression, { ...options, timeout: CHECK_MS });
        if (last.matches !== !!options.isNot) return;
        if (filmed >= max) return;
        await this.camera.hold(1);
      }
    });
    return last;
  }

  // ---- the page and its frames: waits in frames

  private pageWaits(real: Page | Frame, kind: "page" | "frame"): Record<string, unknown> {
    const r = real as unknown as Real;
    /** A wait on an event: the real one with no real-time timeout, filmed until it settles. */
    const pumped = (name: string, at: number) => (...args: unknown[]) => {
      const given = args[at];
      const options = typeof given === "function" ? { predicate: given } : isPlain(given) ? given : {};
      const call = [...args.map(unwrap)];
      call[at] = { ...options, timeout: 0 };
      const promise = (r[name] as (...a: unknown[]) => Promise<unknown>).apply(real, call);
      promise.catch(() => undefined);
      return this.settle(promise, framesOf(options.timeout), `${kind}.${name}`).then((v) => this.wrap(v));
    };
    const readyState = (state: string | undefined) => async () => {
      const now = await (kind === "page" ? (real as Page).mainFrame() : (real as Frame)).evaluate(() => document.readyState);
      return state === "domcontentloaded" ? now !== "loading" : now === "complete";
    };
    const urlOf = () => (kind === "page" ? (real as Page).url() : (real as Frame).url());
    const actOn = (name: string) => (selector: string, ...rest: unknown[]) =>
      ((this.wrap((real as Page).locator(selector)) as Real)[name] as (...a: unknown[]) => Promise<unknown>)(...rest);
    return {
      waitForTimeout: (ms: number) => this.film(() => this.camera.hold(Math.round((ms * FPS) / 1000))),
      waitForLoadState: (state?: string, options: { timeout?: number } = {}) =>
        this.film(() => this.until(readyState(state), framesOf(options.timeout), `The page didn't reach ${state ?? "load"}`)),
      waitForURL: (url: string | RegExp | ((url: URL) => boolean), options: { timeout?: number; waitUntil?: string } = {}) =>
        this.film(() =>
          this.until(
            async () => urlMatches(urlOf(), url) && (options.waitUntil === "commit" || (await readyState(options.waitUntil)())),
            framesOf(options.timeout),
            `The page didn't go to ${String(url)}`,
          ),
        ),
      waitForSelector: (selector: string, options: { state?: State; timeout?: number } = {}) =>
        this.film(async () => {
          const locator = (real as Page).locator(selector);
          const state = options.state ?? "visible";
          await this.until(this.stateHolds(locator, state), framesOf(options.timeout), `${selector} wasn't ${state}`);
          return state === "visible" || state === "attached" ? locator.first().elementHandle() : null;
        }),
      waitForResponse: pumped("waitForResponse", 1),
      waitForRequest: pumped("waitForRequest", 1),
      waitForEvent: pumped("waitForEvent", 1),
      waitForFunction: pumped("waitForFunction", 2),
      waitForNavigation: pumped("waitForNavigation", 0),
      goto: pumped("goto", 1),
      reload: pumped("reload", 0),
      goBack: pumped("goBack", 0),
      goForward: pumped("goForward", 0),
      click: actOn("click"),
      dblclick: actOn("dblclick"),
      tap: actOn("tap"),
      hover: actOn("hover"),
      fill: actOn("fill"),
      press: actOn("press"),
      check: actOn("check"),
      uncheck: actOn("uncheck"),
      selectOption: actOn("selectOption"),
      type: actOn("pressSequentially"),
      dragAndDrop: (source: string, target: string, options?: unknown) =>
        ((this.wrap((real as Page).locator(source)) as Real).dragTo as (t: unknown, o?: unknown) => Promise<void>)((real as Page).locator(target), options),
      ...(kind === "frame" ? { _expect: (expression: string, options: Record<string, unknown>) => this.expectOn(r, expression, options) } : {}),
    };
  }

  // ---- the page's mouse and keyboard, through the camera's pointer

  private mouseActions(): Record<string, unknown> {
    const { camera, pacing } = this;
    type Button = { button?: "left" | "right" | "middle" };
    return {
      move: (x: number, y: number, options: { steps?: number } = {}) =>
        this.film(() => camera.moveTo({ x, y }, { frames: options.steps && options.steps > 1 ? options.steps : pacing.move })),
      down: (options: Button = {}) => this.film(() => camera.down(options)),
      up: (options: Button = {}) => this.film(() => camera.up(options)),
      click: (x: number, y: number, options: Button & { clickCount?: number } = {}) =>
        this.film(async () => {
          await camera.moveTo({ x, y }, { frames: pacing.move });
          await camera.click({ after: pacing.click, button: options.button === "right" ? "right" : "left", count: (options.clickCount ?? 1) >= 2 ? 2 : 1 });
        }),
      dblclick: (x: number, y: number) =>
        this.film(async () => {
          await camera.moveTo({ x, y }, { frames: pacing.move });
          await camera.click({ after: pacing.click, count: 2 });
        }),
      wheel: (_dx: number, dy: number) => this.film(() => camera.scroll(dy, { frames: pacing.scroll })),
    };
  }

  private keyboardActions(real: Page["keyboard"]): Record<string, unknown> {
    const { camera, pacing } = this;
    return {
      type: (text: string) => this.film(() => camera.type(text, { perKey: pacing.perKey })),
      press: (key: string) => this.film(() => camera.press(key, { after: pacing.press })),
      down: (key: string) => this.film(() => real.down(key)),
      up: (key: string) => this.film(() => real.up(key)),
      insertText: (text: string) => this.film(() => real.insertText(text)),
    };
  }
}

/** A filming page's proxies as Playwright's own objects, in an argument or one level into an options object (`{ has: locator }`). */
function unwrap(value: unknown): unknown {
  if (typeof value !== "object" || value === null) return value;
  if (targets.has(value)) return targets.get(value);
  if (Array.isArray(value)) return value.map((v) => (typeof v === "object" && v !== null && targets.has(v) ? targets.get(v) : v));
  if (isPlain(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, typeof v === "object" && v !== null && targets.has(v) ? targets.get(v) : v]));
  return value;
}

/** Whether a page's URL is the one a `waitForURL` names: the same string, a glob of it (`**` anything, `*` within a segment), a RegExp, or a predicate's yes. */
function urlMatches(now: string, url: string | RegExp | ((url: URL) => boolean)): boolean {
  if (typeof url === "function") return url(new URL(now));
  if (url instanceof RegExp) return url.test(now);
  if (!/[*?]/.test(url)) return now === url || now === new URL(url, now).href;
  const pattern = url
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*/g, "\u0000")
    .replace(/\*/g, "[^/]*")
    .replace(/\?/g, ".")
    .replace(/\u0000/g, ".*");
  return new RegExp(`^${pattern}$`).test(now);
}
