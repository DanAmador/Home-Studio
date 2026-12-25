import { access, readdir, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { FolderBrowse } from "@homestudio/contract/api";

/**
 * The app's own folder picker's answer (no typed path needed, on any system): no path = where a person keeps footage
 * (home, Desktop, Downloads, Movies or Videos, and the cloud drives a phone sees, which sit in hidden folders: 816), then on Windows each drive too, so a hand-off folder or a gig's folder is
 * one click away there as on a Mac; a path = its sub-folders. Folders only, no dot names.
 */
export async function browseOf(
  at?: string,
  platform: NodeJS.Platform = process.platform,
  home: string = os.homedir(),
  driveThere: (root: string) => Promise<boolean> = (root) => access(root).then(() => true, () => false),
): Promise<FolderBrowse | null> {
  if (!at) {
    const entries: FolderBrowse["entries"] = [{ name: "Home", path: home }];
    for (const name of ["Desktop", "Downloads", "Movies", "Videos"]) {
      const p = path.join(home, name);
      if (await isFolder(p)) entries.push({ name, path: p });
    }
    entries.push(...(await cloudDrives(home)));
    if (platform === "win32") {
      for (const letter of "ABCDEFGHIJKLMNOPQRSTUVWXYZ") {
        const root = `${letter}:\\`;
        if (await driveThere(root)) entries.push({ name: `${letter}:`, path: root });
      }
    }
    return { path: "", parent: null, entries };
  }
  if (!path.isAbsolute(at) || !(await isFolder(at))) return null;
  const up = path.dirname(at);
  const dirents = await readdir(at, { withFileTypes: true }).catch(() => []);
  const entries = await Promise.all(
    dirents
      // Dot names, and on Windows the system's own folders at a drive's root ($Recycle.Bin, System Volume Information).
      .filter((d) => !d.name.startsWith(".") && !(platform === "win32" && (d.name.startsWith("$") || d.name === "System Volume Information")))
      .map(async (d) => ((d.isDirectory() || (d.isSymbolicLink() && (await isFolder(path.join(at, d.name))))) ? { name: d.name, path: path.join(at, d.name) } : null)),
  );
  return {
    path: at,
    // On a drive root the way up is the drive list (win32) or nothing.
    parent: up === at ? (platform === "win32" ? "" : null) : up,
    entries: entries.flatMap((e) => e ?? []).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" })),
  };
}

/** iCloud Drive and, on a Mac, each cloud app's folder under Library/CloudStorage (Google Drive, Dropbox, OneDrive), where they are. */
async function cloudDrives(home: string): Promise<FolderBrowse["entries"]> {
  const found: FolderBrowse["entries"] = [];
  for (const p of [path.join(home, "Library", "Mobile Documents", "com~apple~CloudDocs"), path.join(home, "iCloudDrive")]) {
    if (await isFolder(p)) found.push({ name: "iCloud Drive", path: p });
  }
  const storage = path.join(home, "Library", "CloudStorage");
  for (const d of await readdir(storage, { withFileTypes: true }).catch(() => [])) {
    if (d.isDirectory() && !d.name.startsWith(".")) found.push({ name: d.name.replace(/^GoogleDrive-/, "Google Drive, "), path: path.join(storage, d.name) });
  }
  return found;
}

const isFolder = (p: string) => stat(p).then((s) => s.isDirectory(), () => false);
