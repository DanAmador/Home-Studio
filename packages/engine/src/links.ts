import { constants } from "node:fs";
import { copyFile, cp, link, stat, symlink } from "node:fs/promises";
import path from "node:path";

/** What `linkOrCopy` did: the link the system allowed, a junction for a folder, or a copy. */
export type LinkKind = "symlink" | "junction" | "copy" | "hardlink";

export interface LinkFs {
  symlink: typeof symlink;
  link: typeof link;
  copyFile: typeof copyFile;
  cp: typeof cp;
  isDirectory: (target: string) => Promise<boolean>;
  platform: NodeJS.Platform;
}

const REAL: LinkFs = {
  symlink,
  link,
  copyFile,
  cp,
  isDirectory: async (target) => (await stat(target)).isDirectory(),
  platform: process.platform,
};

/** Codes a system answers when it refuses a link (Windows without the right, another drive, a drive with none). */
const REFUSED = new Set(["EPERM", "EACCES", "EXDEV", "ENOTSUP", "EOPNOTSUPP", "ENOSYS", "UNKNOWN"]);

/**
 * Puts `at` where `target` is: a symbolic link (a hard one with `hard`), and where the system refuses it a junction
 * for a folder (Windows) or a copy. `exclusive` takes a free name only: a taken one is still EEXIST, link or copy.
 * Answers which was done. `o.fs` lets a test force the refusal.
 */
export async function linkOrCopy(target: string, at: string, o: { hard?: boolean; exclusive?: boolean; fs?: Partial<LinkFs> } = {}): Promise<LinkKind> {
  const fs = { ...REAL, ...o.fs };
  try {
    if (o.hard) await fs.link(target, at);
    else await fs.symlink(target, at);
    return o.hard ? "hardlink" : "symlink";
  } catch (error) {
    if (!REFUSED.has((error as NodeJS.ErrnoException).code ?? "")) throw error;
  }
  if (await fs.isDirectory(target)) {
    if (fs.platform === "win32") {
      try {
        await fs.symlink(path.resolve(target), at, "junction");
        return "junction";
      } catch (error) {
        if (!REFUSED.has((error as NodeJS.ErrnoException).code ?? "")) throw error;
      }
    }
    await fs.cp(target, at, { recursive: true, errorOnExist: true, force: false });
  } else {
    await fs.copyFile(target, at, o.exclusive ? constants.COPYFILE_EXCL : 0);
  }
  return "copy";
}
