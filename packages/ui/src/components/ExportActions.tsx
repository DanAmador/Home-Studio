import { useState, type MouseEvent } from "react";
import { useMutation } from "@tanstack/react-query";
import { Copy, Download, ExternalLink, FolderInput, FolderOpen } from "lucide-react";
import { Button } from "@/components/ui/button";
import { api, explain } from "@/lib/api";
import { YOUTUBE_UPLOAD_URL } from "@/lib/exports";
import { cn } from "@/lib/utils";

/**
 * What a finished export offers wherever it is listed (756): Save shows its file in the computer's file manager, and Open YouTube upload
 * opens YouTube's own upload page with the file shown too, ready to drag in. Nothing is posted from here and no account is asked for.
 * `id` is the export's id; without a `file` (a carousel's slides) there is no video to upload.
 */
export function ExportActions({ id, file, downloadAs, className }: { id: string; file: string | null | undefined; downloadAs?: string; className?: string }) {
  // The folder's path, when the engine could not open a window (a server, no file manager): shown to copy, with the file to download.
  const [folder, setFolder] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reveal = useMutation({
    mutationFn: () => api.showExportInFolder(id),
    onMutate: () => setError(null),
    onSuccess: (r) => setFolder(r.opened ? null : r.path),
    onError: (err) => setError(explain(err).detail),
  });
  const saveToFolder = useMutation({
    mutationFn: () => api.saveExportsToFolder([id]),
    onMutate: () => {
      setError(null);
      setSavedNotice(null);
    },
    onSuccess: (r) => setSavedNotice(`Saved to ${r.folder}`),
    onError: (err) => setError(explain(err).detail),
  });
  // A row of a list opens its export on a click; these buttons are not that click.
  const own = (e: MouseEvent) => e.stopPropagation();
  return (
    <div className={cn("flex min-w-0 flex-wrap items-center gap-1.5 font-sans", className)} onClick={own}>
      <Button type="button" variant="outline" size="xs" disabled={reveal.isPending} onClick={() => reveal.mutate()} title="Show the file in its folder">
        <FolderOpen /> Save
      </Button>
      {file && (
        <Button type="button" variant="outline" size="xs" disabled={saveToFolder.isPending} onClick={() => saveToFolder.mutate()} title="Copy this video and its caption into your post folder">
          <FolderInput /> {saveToFolder.isPending ? "Saving…" : "Save to folder"}
        </Button>
      )}
      {file && (
        <Button asChild variant="outline" size="xs">
          <a href={YOUTUBE_UPLOAD_URL} target="_blank" rel="noreferrer" onClick={() => reveal.mutate()} title="Opens YouTube's upload page and shows the file, to drag in">
            <ExternalLink /> Open YouTube upload
          </a>
        </Button>
      )}
      {savedNotice && <p role="status" className="w-full text-xs text-muted-foreground [.justify-end>&]:text-right">{savedNotice}</p>}
      {folder && (
        <p role="status" className="flex w-full flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
          <span className="tc min-w-0 select-all break-all">{folder}</span>
          <Button type="button" variant="ghost" size="xs" onClick={() => void navigator.clipboard.writeText(folder).catch(() => undefined)}>
            <Copy /> Copy path
          </Button>
          {file && (
            <Button asChild variant="ghost" size="xs">
              <a href={file} download={downloadAs ?? true}>
                <Download /> Download
              </a>
            </Button>
          )}
        </p>
      )}
      {error && <p role="alert" className="w-full text-xs text-destructive">{error}</p>}
    </div>
  );
}
