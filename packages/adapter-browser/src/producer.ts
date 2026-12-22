import { randomUUID } from "node:crypto";
import type {
  CatalogResponse,
  CheckRequest,
  CheckResponse,
  DescribeResponse,
  FilmHooks,
  FilmOutcome,
  FilmProgress,
  FilmRequest,
  Producer,
  Recorder,
  RecordOutcome,
  RecordProgress,
  RecordRequest,
  StatusResponse,
} from "@homestudio/contract";
import { existsSync } from "node:fs";
import path from "node:path";
import type { ProducerStatus } from "@homestudio/contract/api";
import type { BrowserProducerSettings } from "@homestudio/contract/browser";
import { commitOf, failed, message, stageProblem, type HostSettings } from "./host";
import { runRecipes, type ToRecipes } from "./ipc";
import { LEARNED_FILE } from "./provider";
import { DEFAULT_TSCONFIG, providerOf, recorderOf } from "./recipes";

/**
 * What must be on the app's page before HomeStudio films it, checked on the page's HTML as it
 * answers. A page with a password field is always refused as a sign-in screen, whatever this says.
 */
export interface ReadyCheck {
  /** Text that must be on the page, such as a heading only the signed-in product shows. */
  present?: string;
  /** The version the page must say (its HTML contains it), so an older build isn't filmed as the new one. */
  version?: string;
}

/** The producer's settings, with the optional ready check (`"ready": { "present": "Dashboard" }`). */
export type BrowserSettings = BrowserProducerSettings & { ready?: ReadyCheck };

/** The page is a sign-in screen: a password field, or a redirect to a login path. */
export function signInPage(html: string, finalUrl: string): boolean {
  return /<input\b[^>]*\btype\s*=\s*["']?password/i.test(html) || /\/(log-?in|sign-?in|auth)(\/|$)/i.test(new URL(finalUrl).pathname);
}

export interface BrowserProducerOptions {
  /** The ffmpeg that encodes clips: the engine's `config.ffmpeg`; unsaid, the film finds it as the engine does (`findMedia`). */
  ffmpeg?: string;
  /** How long `status` waits for the app's answer. */
  statusTimeoutMs?: number;
  /** The producer's shots folder: what its provider's catalog learns from a film's page is kept there (`.catalog.json`). None, nothing is learned. */
  shotsDir?: string;
}

const quietly = (call: () => void) => {
  try {
    call();
  } catch {
    /* a caller's callback failing is never the film's */
  }
};
const failure = (value: unknown): string | null =>
  typeof value === "object" && value !== null && "error" in value && typeof value.error === "string" ? value.error : null;

/**
 * For recipe authors, signing in and versions. Before any recipe runs, HomeStudio reads the page
 * the producer's `url` opens, and refuses with a plain reason (nothing is recorded) when it is a
 * sign-in screen, lacks the `ready.present` text, or doesn't say `ready.version`. So give the
 * film user a session the app accepts without a login (a seeded user or a dev-only auto-login) at
 * that url; do the signing in in the recipe's `setup` only when the page at `url` can't be
 * reached signed in. Set `ready.present` to something only the feature shows, and `ready.version`
 * to the build id the app prints. The check reads the HTML the server sends: text a script draws
 * afterwards isn't seen, so choose text that is in the served page.
 *
 * The Producer for a web app that is already running at `url`. Its recipes are modules in its
 * repo, and they run in a process of their own for every `describe`, `check` and `film`: tsx
 * registered there with the producer's tsconfig, so they import as they do in the producer's
 * repo, a CommonJS one too (see `child.ts`). A film opens them in HomeStudio's own headless
 * Chromium on a fixed clock, viewport and locale, and the frame-locked camera writes the shot.
 * Status and the producer's commit are answered here, without that process.
 */
export class BrowserProducer implements Producer {
  private readonly url: string;
  private readonly tsconfig: string;
  private readonly host: HostSettings;
  private readonly ready: ReadyCheck;
  private running: { handle: string; cancel: () => void } | null = null;
  /** A recording in its recorder's window: one at a time, and no film beside it. */
  private recording = false;

  constructor(
    private readonly id: string,
    private readonly root: string,
    settings: BrowserSettings,
    private readonly options: BrowserProducerOptions = {},
  ) {
    this.url = settings.url.replace(/\/+$/, "");
    this.ready = settings.ready ?? {};
    this.tsconfig = settings.tsconfig ?? DEFAULT_TSCONFIG;
    this.host = {
      id,
      root,
      url: this.url,
      ...(settings.recipes ? { recipes: settings.recipes } : {}),
      recorder: settings.recorder ?? recorderOf(settings.recipes),
      provider: settings.provider ?? providerOf(settings.recipes),
      ...(settings.films ? { films: settings.films } : {}),
      ...(options.shotsDir ? { learned: path.join(options.shotsDir, LEARNED_FILE) } : {}),
      ...(options.ffmpeg ? { ffmpeg: options.ffmpeg } : {}),
    };
  }

  async describe(): Promise<DescribeResponse> {
    const value = await this.ask({ op: "describe", settings: this.host });
    const error = failure(value);
    if (error) throw new Error(`${this.id}'s recipes couldn't be described: ${error}`);
    return value as DescribeResponse;
  }

  /** Its provider's places, verbs and entries, and what its films' pages last added (marked learned), from the recipes' own process; empty, without one, answered here. */
  async catalog(): Promise<CatalogResponse> {
    if (!existsSync(path.resolve(this.root, this.host.provider!))) return { contract: 1, producer: this.id, commit: await commitOf(this.root), hash: "empty", kinds: {}, entries: [] };
    const value = await this.ask({ op: "catalog", settings: this.host });
    const error = failure(value);
    if (error) throw new Error(`${this.id}'s catalog couldn't be read: ${error}`);
    return value as CatalogResponse;
  }

  /** Parameters against their specs, then the recipe's own `check`. No browser. */
  async check(request: CheckRequest): Promise<CheckResponse> {
    try {
      const value = await this.ask({ op: "check", settings: this.host, request });
      const error = failure(value);
      return error ? { ok: false, problems: [stageProblem(error)] } : (value as CheckResponse);
    } catch (error) {
      return { ok: false, problems: [stageProblem(message(error))] };
    }
  }

  async status(): Promise<StatusResponse> {
    if (this.running) return { ready: false, refusal: "filming", detail: "HomeStudio is filming this app." };
    // A film waits for it as for another film (a refusal that costs it no attempt): both sign the film user in.
    if (this.recording) return { ready: false, refusal: "filming", detail: "HomeStudio is recording in this app." };
    try {
      const res = await fetch(this.url, { signal: AbortSignal.timeout(this.options.statusTimeoutMs ?? 5000), redirect: "follow" });
      if (res.status >= 500) {
        await res.body?.cancel();
        return { ready: false, refusal: "not_ready", detail: `${this.url} answers ${res.status}.` };
      }
      let html = "";
      if (/html|text/i.test(res.headers.get("content-type") ?? "")) html = (await res.text()).slice(0, 2_000_000);
      else await res.body?.cancel();
      if (signInPage(html, res.url || this.url)) return { ready: false, refusal: "not_ready", detail: `${this.url} shows a sign-in page, not the app: give the film user a session that is already signed in.` };
      if (this.ready.present && !html.includes(this.ready.present)) return { ready: false, refusal: "not_ready", detail: `${this.url} doesn't show "${this.ready.present}": it isn't the page the film needs.` };
      if (this.ready.version && !html.includes(this.ready.version)) return { ready: false, refusal: "not_ready", detail: `${this.url} doesn't say version ${this.ready.version}: it's another build of the app.` };
      return { ready: true, refusal: null, detail: null };
    } catch (error) {
      return { ready: false, refusal: "not_ready", detail: `${this.url} doesn't answer: ${message(error)}` };
    }
  }

  async probe(): Promise<ProducerStatus> {
    const s = await this.status();
    const state = s.ready ? "ready" : s.refusal === "filming" ? "busy" : "offline";
    return { state, ready: s.ready, refusal: s.refusal, detail: s.detail, details: { url: this.url }, checkedAt: new Date().toISOString() };
  }

  async cancel(handle: string): Promise<string> {
    if (this.running?.handle !== handle) return "That film isn't running here.";
    this.running.cancel();
    return "The film stops at its next frame.";
  }

  /**
   * Refused unless the app answers; then the recipes' process finds the recipe and checks its
   * parameters, says it has started (the film is running from then on), and films.
   */
  async film(request: FilmRequest, onProgress?: (progress: FilmProgress) => void, hooks?: FilmHooks): Promise<FilmOutcome> {
    const status = await this.status();
    if (!status.ready) return { state: "refused", code: status.refusal ?? "not_ready", ...(status.detail ? { message: status.detail } : {}) };
    const handle = randomUUID();
    const run = runRecipes({ op: "film", settings: this.host, request }, this.tsconfig, (m) => {
      if (m.type === "started") {
        this.running = { handle, cancel: run.cancel };
        quietly(() => hooks?.onStarted?.(handle));
      } else if (m.type === "progress") quietly(() => onProgress?.(m.progress));
    });
    try {
      return (await run.answer) as FilmOutcome;
    } catch (error) {
      const text = message(error);
      return failed("stage_failed", text, [stageProblem(text)]);
    } finally {
      if (this.running?.handle === handle) this.running = null;
    }
  }

  /** Its recorder, when its folder has one (HomeStudio#95): it runs in the recipes' own process, like a film. */
  recorder(): Recorder | null {
    if (!existsSync(path.resolve(this.root, this.host.recorder!))) return null;
    return { record: (request, onProgress, signal) => this.record(request, onProgress, signal) };
  }

  private async record(request: RecordRequest, onProgress?: (p: RecordProgress) => void, signal?: AbortSignal): Promise<RecordOutcome> {
    if (this.recording) return { state: "failed", message: `${this.id} is recording already: one recording at a time.` };
    if (this.running) return { state: "failed", message: `${this.id} is filming: record once its film ends.` };
    this.recording = true;
    const run = runRecipes({ op: "record", settings: this.host, request }, this.tsconfig, (m) => {
      if (m.type === "recording") quietly(() => onProgress?.(m.progress));
    });
    const cancel = () => run.cancel();
    signal?.addEventListener("abort", cancel, { once: true });
    if (signal?.aborted) cancel();
    try {
      return (await run.answer) as RecordOutcome;
    } catch (error) {
      return { state: "failed", message: message(error) };
    } finally {
      signal?.removeEventListener("abort", cancel);
      this.recording = false;
    }
  }

  private ask(request: Exclude<ToRecipes, { op: "cancel" | "film" | "record" }>): Promise<unknown> {
    return runRecipes(request, this.tsconfig).answer;
  }
}
