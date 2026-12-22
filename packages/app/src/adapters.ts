import { existsSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { commandAdapter } from "@homestudio/adapter-command";
import type { Adapters } from "@homestudio/engine";
import { isPackaged, pluginFolders } from "../../engine/src/program-root";

/**
 * The adapters HomeStudio itself ships, and the ones the plug-ins beside it bring (758), registered by its own `main.ts` and
 * `hs`. The browser one is loaded when asked for: the download doesn't carry it (a comedian films no website, and it needs
 * tsx and Playwright), so a program folder without it starts with the rest.
 */
export async function builtInAdapters(env: NodeJS.ProcessEnv = process.env): Promise<Adapters> {
  const browser = await carried(async () => (await import("@homestudio/adapter-browser")).browserAdapter());
  return { ...(await pluginAdapters(env)), ...(browser && { browser }), command: commandAdapter() };
}

/** Each plug-in's `adapters` (the export of its `adapters.ts`, or `adapters.mjs`, which a program folder can load too). */
async function pluginAdapters(env: NodeJS.ProcessEnv): Promise<Adapters> {
  const all: Adapters = {};
  for (const folder of pluginFolders(env)) {
    const file = ["adapters.mjs", ...(isPackaged(env) ? [] : ["adapters.ts"])].map((name) => path.join(folder, name)).find((at) => existsSync(at));
    if (!file) continue;
    let adapters: Adapters | undefined;
    try {
      ({ adapters } = (await import(pathToFileURL(file).href)) as { adapters?: Adapters });
    } catch (error) {
      throw new Error(`The plug-in ${path.basename(folder)} can't be loaded (${file}): ${(error as Error).message}`, { cause: error });
    }
    if (!adapters) throw new Error(`The plug-in ${path.basename(folder)} can't be loaded: ${file} exports no "adapters".`);
    Object.assign(all, adapters);
  }
  return all;
}

/** What `load` gives, or null when this is a program folder that leaves the package out. From source a missing package is an error. */
async function carried<T>(load: () => Promise<T>): Promise<T | null> {
  try {
    return await load();
  } catch (error) {
    if (isPackaged() && (error as { code?: string }).code === "ERR_MODULE_NOT_FOUND") return null;
    throw error;
  }
}
