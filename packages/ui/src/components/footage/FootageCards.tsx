import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { X } from "lucide-react";
import type { ProjectPick, ProjectSummary, Recording } from "@homestudio/contract/api";
import { MadeBy } from "@/components/MadeBy";
import { Button, Card, Cards, Progress, Status } from "@/components/parts";
import { api, ApiError, explain } from "@/lib/api";
import { hasFiles, lengthWords, thumbnailOf } from "@/lib/library";
import { useOwnerTools } from "@/lib/owner-tools";
import { libraryHref } from "@/lib/route";
import { cn } from "@/lib/utils";
import { addFiles, dismiss, projectFolder, useAdding } from "./adding";
import { cardState } from "./state";

const COPIES = "No file window can open here, so videos are picked in the browser and copied in. Press Choose files.";

/**
 * A project's videos as cards, and the two ways more get in (789): dropped on the page, which copies them, or picked with
 * Choose files in the computer's own file window, which links them where they are.
 */
export function FootageCards({ project, recordings, folders, picks, main, onRemove, removing, onAddFolder }: {
  project: string;
  recordings: readonly Recording[];
  /** The library's folders, to choose where new videos go; undefined while it is read. */
  folders: Parameters<typeof projectFolder>[1] | undefined;
  picks: ProjectSummary["picks"];
  /** Whether Choose files is what this screen is for. */
  main: boolean;
  onRemove: (pick: ProjectPick) => void;
  removing: boolean;
  onAddFolder: () => void;
}) {
  const queries = useQueryClient();
  const { simple } = useOwnerTools();
  const [over, setOver] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [noWindow, setNoWindow] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const shown = new Set(recordings.map((r) => r.path));
  const adding = useAdding(project).filter((a) => !a.path || !shown.has(a.path));
  const add = (files: File[]) => {
    setSaid(null);
    void addFiles(project, files, queries).then(setSaid);
  };

  // The whole page takes a drop, so a video let go beside the drop area doesn't open in the browser instead.
  useEffect(() => {
    const move = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      setOver(true);
    };
    const leave = (e: DragEvent) => !e.relatedTarget && setOver(false);
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      setOver(false);
      add([...(e.dataTransfer?.files ?? [])]);
    };
    window.addEventListener("dragover", move);
    window.addEventListener("dragleave", leave);
    // Before the app's own (hooks/useFileDrop.ts), which says a file nobody took was refused.
    window.addEventListener("drop", drop, true);
    return () => {
      window.removeEventListener("dragover", move);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("drop", drop, true);
    };
  });

  const browser = () => {
    setNoWindow(true);
    setSaid(COPIES);
    // A browser may refuse to open its picker this long after the press; the next press opens it.
    input.current?.click();
  };
  const choose = async () => {
    if (noWindow) return input.current?.click();
    setChoosing(true);
    setSaid(null);
    try {
      const picked = await api.pickFiles(projectFolder(project, folders ?? []), project);
      if (!picked.window) return browser();
      await Promise.all([queries.invalidateQueries({ queryKey: ["library"] }), queries.invalidateQueries({ queryKey: ["projects"] })]);
      setSaid(picked.refused.map((r) => `${r.file}: ${r.why}`).join(" ") || null);
    } catch (error) {
      // Another computer's screen: the engine opens no window for it.
      if (error instanceof ApiError && error.status === 403) return browser();
      setSaid(explain(error).detail);
    } finally {
      setChoosing(false);
    }
  };

  return (
    <div className="space-y-3">
      <Cards aria-label="Videos">
        {recordings.map((r) => {
          const state = cardState(r);
          const pick = picks.find((k) => k.kind === "recording" && k.recording === r.path);
          return (
            <Card
              key={r.path}
              title={r.file}
              href={libraryHref({ source: `folder:${r.folder}` })}
              picture={thumbnailOf(r) ?? undefined}
              time={r.seconds === null ? undefined : lengthWords(r.seconds)}
              actions={
                pick && (
                  <>
                    <Button look="bare" aria-label={`Remove ${r.path}`} disabled={removing} onClick={() => onRemove({ kind: "recording", recording: r.path })}>
                      <X aria-hidden className="size-3.5" /> Remove
                    </Button>
                    {!simple && <MadeBy madeBy={pick.madeBy} verb="Picked" />}
                  </>
                )
              }
            >
              {"bar" in state ? <Progress {...state.bar} /> : <Status is={state.is}>{state.word}</Status>}
            </Card>
          );
        })}
        {adding.map((a) => (
          <Card key={a.id} title={a.name} actions={a.failed ? <Button look="bare" aria-label={`Dismiss ${a.name}`} onClick={() => dismiss(a.id)}>Dismiss</Button> : undefined}>
            {a.failed ? (
              <p role="alert" className="text-destructive">{a.failed}</p>
            ) : (
              <Progress label={a.sent === null ? "Waiting its turn" : a.sent < 1 ? "Copying it in" : "Reading the video"} value={a.sent === null ? 0 : a.sent < 1 ? a.sent * 100 : null} />
            )}
          </Card>
        ))}
        <li className={cn("grid aspect-video min-h-36 place-content-center justify-items-center gap-1.5 self-start rounded-lg border border-dashed border-input p-2 text-center type-body text-muted-foreground", over && "border-primary bg-primary/10")}>
          <p>Drop videos here</p>
          <Button look={main ? "main" : "plain"} disabled={choosing || !folders} onClick={() => void choose()}>
            {choosing ? "Choosing…" : "Choose files"}
          </Button>
          <Button look="bare" onClick={onAddFolder}>
            Add a whole folder
          </Button>
        </li>
      </Cards>
      <input ref={input} type="file" multiple hidden aria-label="Videos to copy in" accept="video/*,audio/*,image/*,.mkv,.mov" onChange={(e) => (add([...(e.target.files ?? [])]), (e.target.value = ""))} />
      {choosing && <p role="status">Pick your videos in the window that opened. It may be behind this one.</p>}
      {said && <p role="status">{said}</p>}
    </div>
  );
}
