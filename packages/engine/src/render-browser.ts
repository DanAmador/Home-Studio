import { type InstalledBrowser, installedBrowser } from "./media/where";
import { runFile } from "./processes";
import { isPackaged } from "./program-root";

/**
 * Which browser HyperFrames draws with in a download: the computer's own Chrome or Edge, so the download needn't carry one.
 * From source nothing is named, and HyperFrames uses the Chrome it keeps for itself, the version it was tested with.
 */

/** The installed browser that didn't start, by its file. HyperFrames then downloads its own; a restart asks the installed one again. */
let refused: string | null = null;

export function browserToUse(env: NodeJS.ProcessEnv = process.env): InstalledBrowser | null {
  if (!isPackaged(env)) return null;
  const found = installedBrowser(env);
  return found && found.file !== refused ? found : null;
}

/** Leaves the installed browser alone until the next start. False when none was in use, so there is nothing else to try. */
export function refuseBrowser(env: NodeJS.ProcessEnv = process.env): boolean {
  const used = env.HYPERFRAMES_BROWSER_PATH ? null : browserToUse(env);
  if (used) refused = used.file;
  return used !== null;
}

/**
 * Starts the installed browser once to ask its version, before a render. HyperFrames asks the same and gives up after 5
 * seconds, which a browser's first start of the day can take; asked here first, it answers at once.
 */
export async function wakeBrowser(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const used = env.HYPERFRAMES_BROWSER_PATH ? null : browserToUse(env);
  if (!used) return;
  // Windows throws at once for a file that is no program, where a Mac answers with the error.
  const starts = await new Promise<boolean>((resolve) => runFile(used.file, ["--version"], { timeout: 60_000 }, (error) => resolve(!error))).catch(() => false);
  if (!starts) refuseBrowser(env);
}

/** Whether HyperFrames' last words say the browser itself never ran, and not that the composition is wrong. */
export const browserNeverRan = (said: string): boolean => /Chrome cannot start|Failed to launch the browser process|crashed at launch/i.test(said);

/** Delays (ms) before the two automatic retries when Chrome fails to start in time (W5). */
export const CHROME_RETRY_DELAYS: readonly number[] = [3_000, 6_000];

const NO_BROWSER_FOUND = /Could not find Chrome|no usable browser|browser executable.*not found|executable doesn't exist|Cannot find Chrome/i;

/** Whether an error says Chrome couldn't start in time (worth waiting and trying again), as opposed to Chrome not being installed. */
export const browserStartTimedOut = (said: string): boolean =>
  !NO_BROWSER_FOUND.test(said) &&
  (browserNeverRan(said) || /(?:Chrome|browser).{0,60}timed? ?out|timed? ?out.{0,80}(?:connect to the browser|WS endpoint|launch.{0,30}browser|Chrome)/i.test(said));

/** Both an error's message and its cause (hyperframes puts the CLI's tail in `cause`). */
export function errorDetail(error: unknown): string {
  if (!(error instanceof Error)) return String(error ?? "");
  return error.cause !== undefined ? `${error.message}\n${String(error.cause)}` : error.message;
}

/** Waits `ms`, stopping immediately with `Cancelled.` if `signal` aborts. */
export function sleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(new Error("Cancelled."));
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("Cancelled."));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    timer.unref();
    signal.addEventListener("abort", onAbort, { once: true });
  });
}
