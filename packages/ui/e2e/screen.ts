// Opening a screen the way a person does, in Chromium, and saying plainly when it didn't open: the page's own
// "This page didn't load" notice, an exception thrown in the page, or what the screen must show never showing.
import { mkdirSync } from "node:fs";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";

/** Where the screens are saved as they are checked, when `HOMESTUDIO_E2E_SHOTS` names a folder. */
const shots = process.env.HOMESTUDIO_E2E_SHOTS;

// One process on a Mac at a desk, where a sandboxed agent may not start Chromium's helpers; its usual way everywhere else: on
// Windows the one-process browser closed itself under the suite.
const ONE_PROCESS = process.platform === "darwin" && !process.env.CI;
const launchChromium = () => chromium.launch(ONE_PROCESS ? { args: ["--single-process", "--in-process-gpu", "--disable-gpu"] } : {});
const screenBrowsers = new WeakMap<Browser, Browser>();

export async function launch(): Promise<Browser> {
  const root = await launchChromium();
  const close = root.close.bind(root);
  root.close = async (...args) => {
    await screenBrowsers.get(root)?.close();
    await close(...args);
  };
  return root;
}

/** The requests a page asked for that have not ended yet, by URL: what a page that never loads is waiting on (764). */
const pendingOf = new WeakMap<Page, Map<object, string>>();

/** A page of its own, at a laptop's size, that keeps every exception thrown in it and the requests still open. */
export async function newScreen(browser: Browser): Promise<{ page: Page; thrown: string[] }> {
  await screenBrowsers.get(browser)?.close();
  const screenBrowser = await launchChromium();
  screenBrowsers.set(browser, screenBrowser);
  const page = await screenBrowser.newPage({ viewport: { width: 1440, height: 900 } });
  const thrown: string[] = [];
  page.on("pageerror", (e) => thrown.push(e.stack || e.message || String(e)));
  const pending = new Map<object, string>();
  pendingOf.set(page, pending);
  page.on("request", (r) => pending.set(r, `${r.method()} ${r.url()}`));
  page.on("requestfinished", (r) => pending.delete(r));
  page.on("requestfailed", (r) => pending.delete(r));
  return { page, thrown };
}

const FAILED = "This page didn't load";

/**
 * Waits until the screen shows `mustShow`, and fails at once if it shows the page's failure notice instead, or when anything
 * was thrown in the page. `name` saves it to HOMESTUDIO_E2E_SHOTS as `<name>.png`.
 */
export async function expectScreen(screen: { page: Page; thrown: string[] }, mustShow: string | RegExp, name?: string, ms = 30_000): Promise<void> {
  const { page, thrown } = screen;
  const end = Date.now() + ms;
  const want = page.getByText(mustShow).filter({ visible: true }).first();
  const failed = page.getByText(FAILED);
  for (;;) {
    if (thrown.length) throw new Error(`The page threw: ${thrown.join("\n")}`);
    if (await failed.count()) {
      const detail = await page.locator("details pre").first().textContent().catch(() => "");
      throw new Error(`${page.url()} shows "${FAILED}": ${detail}`);
    }
    if (await want.isVisible().catch(() => false)) break;
    if (Date.now() > end) {
      const text = (await page.locator("body").innerText().catch(() => "")).slice(0, 600).replace(/\s*\n\s*/g, " | ");
      throw new Error(`${page.url()} never showed ${String(mustShow)}; it shows: ${text}`);
    }
    await page.waitForTimeout(150);
  }
  if (shots && name) {
    mkdirSync(shots, { recursive: true });
    await page.screenshot({ path: path.join(shots, `${name}.png`) });
  }
}

/** Opens `hash` (`#/:library`, say) on the studio at `url` and checks it as `expectScreen` does. */
export async function openScreen(screen: { page: Page; thrown: string[] }, url: string, hash: string, mustShow: string | RegExp, name?: string): Promise<void> {
  try {
    await screen.page.goto(`${url}/${hash}`);
  } catch (error) {
    // The first Windows run (764) timed out here on every page after the second with no word of why: say what was still
    // loading, and whether the engine itself still answers (a stuck engine, not a stuck request).
    const open = [...(pendingOf.get(screen.page)?.values() ?? [])];
    const t0 = Date.now();
    const engine = await fetch(`${url}/api/producers`, { signal: AbortSignal.timeout(5000) }).then((r) => `answers ${r.status} in ${Date.now() - t0} ms`, (e: Error) => `doesn't answer (${e.message})`);
    throw new Error(`${(error as Error).message}\nStill loading: ${open.length ? open.join(", ") : "nothing"}\nThe engine ${engine}.`);
  }
  await expectScreen(screen, mustShow, name);
}
