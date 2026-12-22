import { randomUUID } from "node:crypto";
import { mkdir, open, rm } from "node:fs/promises";
import path from "node:path";
import { replaceFile } from "../replace-file";

/**
 * Writes a file all or nothing: the bytes go to a file beside it, are flushed to disk, and only then is it
 * renamed over the old one. A crash, a full disk or a power cut leaves the old file whole (and at worst a
 * stray `.tmp` beside it); an error cleans the stray file up. Missing folders are made.
 */
export async function writeAtomic(file: string, data: string | Uint8Array): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const staged = `${file}.${randomUUID()}.tmp`;
  try {
    const handle = await open(staged, "w");
    try {
      await handle.writeFile(data);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await replaceFile(staged, file);
  } catch (error) {
    await rm(staged, { force: true }).catch(() => undefined);
    throw error;
  }
}
