import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** Whether `moduleUrl` (`import.meta.url`) is the program being run, resolving symlinks on both sides. */
export function isEntry(moduleUrl: string): boolean {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(fileURLToPath(moduleUrl)) === realpathSync(process.argv[1]);
  } catch {
    return false;
  }
}
