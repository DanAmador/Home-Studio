import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { CompositionSummary } from "@homestudio/contract/api";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { api, explain } from "@/lib/api";
import { fromWords, LOOSE_NAME } from "@/lib/projects";
import { cn } from "@/lib/utils";

/** What the dialogs need of a composition. */
export type Subject = Pick<CompositionSummary, "name" | "title" | "project" | "projectFrom" | "width" | "height">;

/** Rename, Move to project and Make a copy, shared by the Compositions card's menu and the studio's title menu. Each closes itself with `onClose`. */
function useRefresh() {
  const queryClient = useQueryClient();
  return () => {
    for (const key of ["compositions", "composition", "projects"]) void queryClient.invalidateQueries({ queryKey: [key] });
  };
}

/** Its title; its name stays. */
export function RenameDialog({ c, onClose }: { c: Subject; onClose: () => void }) {
  const shown = c.title || c.name;
  const [title, setTitle] = useState(shown);
  const refresh = useRefresh();
  const rename = useMutation({
    mutationFn: () => api.setAbout(c.name, { title: title.trim() }),
    onSuccess: () => {
      refresh();
      onClose();
    },
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (title.trim()) rename.mutate();
          }}
        >
          <DialogHeader>
            <DialogTitle>Rename {shown}</DialogTitle>
            <DialogDescription>Its title, on its card and in the studio. Its name, <span className="tc">{c.name}</span>, stays.</DialogDescription>
          </DialogHeader>
          <Input value={title} onChange={(e) => setTitle(e.target.value)} aria-label="Title" autoFocus />
          {rename.isError && <p className="text-xs text-destructive">{explain(rename.error).detail}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={!title.trim() || title.trim() === shown || rename.isPending}>
              {rename.isPending ? "Renaming…" : "Rename"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Pick a project or name a new one: one change, which Undo takes back. `onMoved` hears where it went. */
export function MoveDialog({ c, projects, onClose, onMoved }: { c: Subject; projects: string[]; onClose: () => void; onMoved?: (to: string | null) => void }) {
  const shown = c.title || c.name;
  const [to, setTo] = useState(c.projectFrom === "meta" ? (c.project ?? "") : "");
  const refresh = useRefresh();
  const move = useMutation({
    mutationFn: (project: string | null) => api.moveToProject(c.name, project),
    onSuccess: (after) => {
      refresh();
      onMoved?.(after.project);
      onClose();
    },
  });
  const others = projects.filter((p) => p !== c.project);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (to.trim()) move.mutate(to.trim());
          }}
        >
          <DialogHeader>
            <DialogTitle>Move {shown} to a project</DialogTitle>
            <DialogDescription>
              It is in <span className="font-medium text-foreground">{c.project ?? LOOSE_NAME}</span> now, {fromWords(c)}. Pick a project or name a new one. One change: Undo takes it back.
            </DialogDescription>
          </DialogHeader>
          <Input value={to} onChange={(e) => setTo(e.target.value)} onFocus={(e) => e.target.select()} aria-label="Project" placeholder="A project’s name" maxLength={100} autoFocus />
          {others.length > 0 && (
            <div role="group" aria-label="Projects" className="flex max-h-40 flex-wrap gap-1.5 overflow-y-auto">
              {others.map((p) => (
                <button key={p} type="button" onClick={() => setTo(p)} aria-pressed={to === p} className={cn("rounded-full border px-3 py-1 text-xs", to === p ? "border-primary bg-primary/10 text-foreground" : "text-muted-foreground hover:text-foreground")}>
                  {p}
                </button>
              ))}
            </div>
          )}
          {move.isError && <p className="text-xs text-destructive">{explain(move.error).detail}</p>}
          <DialogFooter>
            {c.projectFrom === "meta" && (
              <Button type="button" variant="ghost" className="mr-auto" disabled={move.isPending} onClick={() => move.mutate(null)}>
                Follow its footage again
              </Button>
            )}
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={!to.trim() || to.trim() === c.project || move.isPending}>
              {move.isPending ? "Moving…" : "Move"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** `my-cut-copy` from `My Cut copy`: a name is lower-case words with dashes. */
const slugOf = (s: string) => s.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

/** A new composition of its own, at its shape: the name it goes by. `onCopied` hears the new name. */
export function CopyDialog({ c, onClose, onCopied }: { c: Subject; onClose: () => void; onCopied: (name: string) => void }) {
  const shown = c.title || c.name;
  const [to, setTo] = useState(`${c.name}-copy`);
  const name = slugOf(to);
  const refresh = useRefresh();
  const copy = useMutation({
    mutationFn: () => api.copyComposition(c.name, name, c.width, c.height),
    onSuccess: (made) => {
      refresh();
      onClose();
      onCopied(made.name);
    },
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (name) copy.mutate();
          }}
        >
          <DialogHeader>
            <DialogTitle>Make a copy of {shown}</DialogTitle>
            <DialogDescription>A new composition with its scenes, text, effects and sound. Name it.</DialogDescription>
          </DialogHeader>
          <Input value={to} onChange={(e) => setTo(e.target.value)} onFocus={(e) => e.target.select()} aria-label="Name of the copy" maxLength={100} autoFocus />
          {copy.isError && <p className="text-xs text-destructive">{explain(copy.error).detail}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={!name || name === c.name || copy.isPending}>
              {copy.isPending ? "Copying…" : "Make a copy"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
