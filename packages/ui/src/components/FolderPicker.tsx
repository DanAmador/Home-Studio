import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button, Row, Rows } from "@/components/parts";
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
    <div role="group" aria-label="Folders" className="min-w-0 rounded-md border bg-background p-1.5 type-body">
      <p className="tc wrap-anywhere px-2.5 type-small text-muted-foreground">{here ? here.path || start : "…"}</p>
      <p className="px-2.5 pb-1 type-small text-muted-foreground">Example: {here?.platform === "win32" ? "C:\\Users\\you\\Videos" : "/Users/you/Movies"}</p>
      <div className="max-h-48 overflow-y-auto">
        <Rows aria-label="In this folder">
          {here && here.parent !== null && <Row title="↑ Up" onSelect={() => setAt(here.parent!)} />}
          {browse.isError && <Row title="That is not a folder." wrap actions={<Button look="bare" onClick={() => setAt("")}>Start again</Button>} />}
          {here?.entries.map((e) => (
            <Row key={e.path} title={e.name} onSelect={() => setAt(e.path)} />
          ))}
          {here?.videos?.map((v) => <Row key={v.name} title={v.name} time={v.seconds == null ? "Length unavailable" : formatDuration(v.seconds)} />)}
          {here && here.entries.length === 0 && !here.videos?.length && <Row title="No folders or videos inside." />}
        </Rows>
      </div>
      <Button className="mt-1.5" disabled={!here?.path} onClick={() => here?.path && onChoose(here.path)}>
        Choose this folder
      </Button>
    </div>
  );
}
