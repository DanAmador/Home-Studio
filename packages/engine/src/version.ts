import { readFileSync } from "node:fs";
import path from "node:path";
import { programRoot } from "./program-root";
import { storeVersion } from "./store";

/** What the running app says of itself: its one version (the root package.json of the program folder) and the store version it writes. */
export interface AppVersion {
  version: string;
  storeVersion: number;
}

/** The app's version: the root `package.json` of the folder it runs from, the one place it is written. "unknown" when that file is missing. */
export function appVersion(root: string = programRoot()): AppVersion {
  let version = "unknown";
  try {
    const found = (JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as { version?: unknown }).version;
    if (typeof found === "string" && found) version = found;
  } catch {
    /* a copy of the folder without its package.json */
  }
  return { version, storeVersion: storeVersion() };
}
