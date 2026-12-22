import { rename, rm } from "node:fs/promises";

/**
 * Renames that survive Windows (764). On Mac and Linux a rename is done at once. On Windows it fails with EPERM, EACCES
 * or EBUSY while another program holds the file it replaces or moves (a virus scanner does for a moment after every
 * write; Explorer's preview, a backup, a player do for longer), so it is tried again for about two seconds before the
 * error stands. Every rename in the engine goes through here: a test (windows-doors.test.ts) fails for one that doesn't.
 */

/** What Windows answers while another program holds a file a rename touches. */
const HELD = new Set(["EPERM", "EACCES", "EBUSY"]);

type Move = (from: string, to: string) => Promise<void>;

async function retryHeld(from: string, to: string, platform: NodeJS.Platform, move: Move): Promise<void> {
  for (let wait = 25; ; wait *= 2) {
    try {
      await move(from, to);
      return;
    } catch (error) {
      if (platform !== "win32" || !HELD.has((error as NodeJS.ErrnoException).code ?? "") || wait > 1000) throw error;
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
}

/**
 * Puts `staged` (a file just written beside it) in `file`'s place, so a reader sees the old file or the new one. When it
 * never goes in, the staged copy is removed before the error stands, so nothing is left lying under a temporary name.
 */
export async function replaceFile(staged: string, file: string, platform: NodeJS.Platform = process.platform, move: Move = rename): Promise<void> {
  try {
    await retryHeld(staged, file, platform, move);
  } catch (error) {
    await rm(staged, { force: true });
    throw error;
  }
}

/** Moves a file or folder (to the trash, to another folder), waiting out Windows' hold as `replaceFile` does; nothing is removed when it fails. */
export function moveFile(from: string, to: string, platform: NodeJS.Platform = process.platform, move: Move = rename): Promise<void> {
  return retryHeld(from, to, platform, move);
}
