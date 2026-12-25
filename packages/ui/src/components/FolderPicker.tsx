import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { formatDuration } from "@/lib/format";

/**
 * The app's own folder picker (555; shared by 640): a small list of the engine's folders, click one to go in, Up to go
 * back, Choose to take the one shown. A browser never gives a page a folder's path, and a typed one breaks on the
 * other system's slashes and drive letters, so every place that asks for a folder (Add a folder, a hand-off folder)
 * picks it here. It starts where people keep things (home, Desktop, Downloads, Videos, cloud drives) and, on Windows, each drive; `start` names that list.
 */
export function FolderPicker({ from, onChoose, start = "Where footage usually is" }: { from: string; onChoose: (path: string) => void; start?: string }) {
  // A typed path starts the list there; if it is not a folder, the list says so and offers the usual places.
  const [at, setAt] = useState(from);
  const browse = useQuery({ queryKey: ["browse", at], queryFn: () => api.browseFolders(at || undefined), retry: false });
  const here = browse.data;
  return (
    <div role="group" aria-label="Folders" className="min-w-0 rounded-md border bg-card/60 p-1.5">
      <p className="tc truncate px-1 pb-1 text-[12px] text-muted-foreground">{here ? here.path || start : "…"}</p>
      <p className="px-1 text-[12px] text-muted-foreground">Example: {here?.platform === "win32" ? "C:\\Users\\you\\Videos" : "/Users/you/Movies"}</p>
      <ul className="max-h-48 space-y-0.5 overflow-y-auto">
        {here && here.parent !== null && (
          <li>
            <button type="button" onClick={() => setAt(here.parent!)} className="w-full rounded px-1.5 py-1 text-left text-muted-foreground hover:bg-muted">
              ↑ Up
            </button>
          </li>
        )}
        {browse.isError && (
          <li className="px-1.5 py-1 text-destructive">
            That is not a folder.{" "}
            <button type="button" className="underline" onClick={() => setAt("")}>
              Start again
            </button>
          </li>
        )}
        {here?.entries.map((e) => (
          <li key={e.path}>
            <button type="button" onClick={() => setAt(e.path)} className="w-full truncate rounded px-1.5 py-1 text-left hover:bg-muted">
              {e.name}
            </button>
          </li>
        ))}
        {here?.videos?.map((v) => <li key={v.name} className="flex justify-between gap-4 px-1.5 py-1"><span className="truncate">{v.name}</span><span className="shrink-0 text-muted-foreground">{v.seconds == null ? "Length unavailable" : formatDuration(v.seconds)}</span></li>)}
        {here && here.entries.length === 0 && !here.videos?.length && <li className="px-1.5 py-1 text-muted-foreground">No folders or videos inside.</li>}
      </ul>
      <Button type="button" size="sm" className="mt-1.5" disabled={!here?.path} onClick={() => here?.path && onChoose(here.path)}>
        Choose this folder
      </Button>
    </div>
  );
}
