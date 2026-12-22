import { statfsSync } from "node:fs";
import path from "node:path";

/**
 * Free space on the disk under a folder (696): what a render, a prep or footage brought in checks before it is queued, so a
 * job is refused with the room it needs instead of failing half way with a full disk. `HOMESTUDIO_FREE_BYTES` stands in for
 * the disk's answer (a test, or trying the refusal on a machine with room), as `HOMESTUDIO_STORE` stands in for the store.
 */
export function freeBytes(dir: string, env: NodeJS.ProcessEnv = process.env): number | null {
  const stand = env.HOMESTUDIO_FREE_BYTES;
  if (stand !== undefined && stand.trim() !== "" && Number.isFinite(Number(stand))) return Math.max(0, Number(stand));
  // The folder may not exist yet (a composition's first render): the nearest one that does is on the same disk.
  for (let at = path.resolve(dir); ; at = path.dirname(at)) {
    try {
      const s = statfsSync(at);
      return Number(s.bavail) * Number(s.bsize);
    } catch {
      if (path.dirname(at) === at) return null;
    }
  }
}

/** Bytes in words, as the Storage panel shows them: `1.4 GB`, `320 MB`, `12 KB`. */
export function sizeWords(bytes: number): string {
  const units = ["bytes", "KB", "MB", "GB", "TB"];
  let n = Math.max(0, bytes);
  let u = 0;
  while (n >= 1000 && u < units.length - 1) {
    n /= 1000;
    u++;
  }
  return u === 0 ? `${Math.round(n)} bytes` : `${n >= 10 ? Math.round(n) : Math.round(n * 10) / 10} ${units[u]}`;
}

/** What a job keeps free beyond its own estimate: the system and everything else on the disk must still write. */
export const HEADROOM = 1_000_000_000;

/**
 * Null when `needed` bytes (plus the headroom) fit on the disk under `dir`, else the refusal in plain words, naming the room
 * needed and what is free. A disk that can't be asked (no statfs) lets the job through: the write error then says it.
 */
export function noRoom(dir: string, needed: number, what: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const free = freeBytes(dir, env);
  const want = Math.ceil(needed) + HEADROOM;
  if (free === null || free >= want) return null;
  return `Not enough free space for ${what}: it needs about ${sizeWords(want)} free and the disk has ${sizeWords(free)}. Free ${sizeWords(want - free)} (Settings → Storage lists what takes room) and try again.`;
}

/** A write that failed because the disk is full or read-only, in plain words; null for any other error. */
export function writeFailure(error: unknown): string | null {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  // A child (ffmpeg, the renderer) says it in its own words, not as a code.
  const words = error instanceof Error ? error.message : String(error ?? "");
  if (code === "ENOSPC" || /\bENOSPC\b|No space left on device/i.test(words)) return "The disk is full, so HomeStudio couldn't write. Free some space (Settings → Storage lists what takes room) and run it again.";
  if (code === "EDQUOT") return "Your disk quota is used up, so HomeStudio couldn't write. Free some space (Settings → Storage) and run it again.";
  if (code === "EROFS") return "The disk is read-only, so HomeStudio couldn't write.";
  return null;
}
