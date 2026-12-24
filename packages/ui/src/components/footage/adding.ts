import { useMemo, useSyncExternalStore } from "react";
import type { QueryClient } from "@tanstack/react-query";
import type { LibraryFolder } from "@homestudio/contract/api";
import { api, explain } from "@/lib/api";
import { ask } from "@/lib/dialogs";
import { isRecordingFile, sizeWords } from "@/lib/library";

/**
 * Videos dropped on a project, or picked in the browser: copied into the library one at a time, then put in the project.
 * Kept outside the page, so a copy goes on, and still shows, when another tab or page is opened meanwhile.
 */

/** Above this many bytes, the size is said and asked about before anything is copied. */
export const ASK_ABOVE = 2 * 1024 ** 3;

export interface Adding {
  id: number;
  project: string;
  name: string;
  /** How much of it is copied, 0 to 1; null while it waits for the ones before it. */
  sent: number | null;
  /** Why it didn't go in. */
  failed?: string;
  /** The recording it became. */
  path?: string;
}

let all: readonly Adding[] = [];
const listeners = new Set<() => void>();
const set = (next: readonly Adding[]) => {
  all = next;
  listeners.forEach((l) => l());
};
const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l));
const change = (id: number, to: Partial<Adding>) => set(all.map((a) => (a.id === id ? { ...a, ...to } : a)));

export const dismiss = (id: number) => set(all.filter((a) => a.id !== id));

/** What is being added to `project`. */
export function useAdding(project: string): Adding[] {
  const now = useSyncExternalStore(subscribe, () => all);
  return useMemo(() => now.filter((a) => a.project === project), [now, project]);
}

/** The library folder a project's new videos go in: one named after it, past any that another project holds. */
export function projectFolder(project: string, folders: readonly Pick<LibraryFolder, "name" | "project">[]): string {
  const base = project.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 90) || "videos";
  const others = new Set(folders.filter((f) => (f.project ?? f.name) !== project).map((f) => f.name));
  let name = base;
  for (let i = 2; others.has(name); i++) name = `${base}-${i}`;
  return name;
}

let next = 0;
let line: Promise<void> = Promise.resolve();

/** Copies `files` into `project`. Answers why any were left out at once; how each copy goes is `useAdding`'s. */
export async function addFiles(project: string, files: readonly File[], queries: QueryClient): Promise<string | null> {
  const media = files.filter((f) => isRecordingFile(f.name));
  const left = files.filter((f) => !media.includes(f)).map((f) => f.name);
  const said = left.length ? `Left out, not a video, a sound or a picture: ${left.join(", ")}. A folder goes in with Add a whole folder.` : null;
  if (media.length === 0) return said;
  const size = media.reduce((sum, f) => sum + f.size, 0);
  if (size > ASK_ABOVE && !(await ask(`${media.length === 1 ? media[0]!.name : `These ${media.length} files`} ${media.length === 1 ? "is" : "are"} ${sizeWords(size)}. Adding them this way copies them, so they take that much more room on your disk.`, "Copy"))) return said;
  const rows = media.map((file) => ({ file, row: { id: ++next, project, name: file.name, sent: null } satisfies Adding }));
  set([...all, ...rows.map((r) => r.row)]);
  line = line.then(async () => {
    for (const { file, row } of rows) {
      try {
        change(row.id, { sent: 0 });
        const folder = projectFolder(project, (await api.library()).folders);
        const came = await api.uploadRecording(folder, file, (sent) => change(row.id, { sent }));
        change(row.id, { sent: 1, path: came.path });
        await api.setFolderProject(came.folder, project);
        await Promise.all([queries.invalidateQueries({ queryKey: ["library"] }), queries.invalidateQueries({ queryKey: ["projects"] })]);
        dismiss(row.id);
      } catch (error) {
        change(row.id, { failed: explain(error).detail });
      }
    }
  });
  return said;
}
