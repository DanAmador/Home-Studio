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
