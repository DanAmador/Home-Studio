import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { replaceFile } from "../replace-file";
import type { Store } from "../store";

/**
 * Where a connected account's keys are kept, for every destination (one-studio-every-maker 640): one file under the
 * store's `connections/`, named after the destination's id, so a HubSpot or a TikTok account lands beside YouTube's
 * with nothing to choose. The name is held to what every system can make: lower-case letters, digits and dashes, not
 * one of the names Windows keeps for devices (con, nul, com1…), so an account connected on a Mac is a file a Windows
 * store can hold too, and the reverse.
 */
export const CONNECTIONS_DIR = "connections";

/** The names Windows refuses for a file, with any ending: its devices. */
const WINDOWS_DEVICES = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;

/** Why `destination` can't name an account file, or null when it can. */
export function whyNotAccountName(destination: string): string | null {
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(destination)) return `"${destination}" isn't a destination's id: lower-case letters, digits and single dashes only.`;
  if (destination.length > 64) return `"${destination}" is longer than 64 characters.`;
  if (WINDOWS_DEVICES.test(destination)) return `"${destination}" is a name Windows keeps for a device, so no store can hold its file.`;
  return null;
}

/** A destination's account file, relative to the store: `connections/<id>.json`. Throws for an id no system can hold. */
export function accountFile(destination: string): string {
  const why = whyNotAccountName(destination);
  if (why) throw new Error(why);
  return `${CONNECTIONS_DIR}/${destination}.json`;
}

/** Puts a staged account file in place, waiting out Windows' hold (moved to replace-file.ts for every write, 764). */
export { replaceFile } from "../replace-file";

/**
 * Writes a destination's account file: kept out of the store's git, created readable by the owner alone where the
 * system has such modes (Mac, Linux; on Windows the store under the owner's profile is already theirs alone, and the
 * mode is ignored), staged and put in place so a reader never sees half of it.
 */
export async function writeAccount(store: Store, destination: string, value: unknown): Promise<void> {
  const rel = accountFile(destination);
  await store.ensure();
  // A store made before connections existed has no line for them in its .gitignore; a key must never be one `git add .` finds.
  await store.ignore(`${CONNECTIONS_DIR}/`);
  const file = store.path(rel);
  await mkdir(path.dirname(file), { recursive: true });
  const staged = `${file}.${randomUUID()}.tmp`;
  await writeFile(staged, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  await replaceFile(staged, file);
}
