import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Workflow, WorkflowNode } from "@homestudio/contract/api";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { api, explain, retryReach } from "@/lib/api";
import { cn } from "@/lib/utils";
import { bySuit, useProjectKind } from "./suits";
import { aboutParts, clipsDrop, copyHref, copyId, fileOf, kindGroups, paletteName, paletteNodes, projectFirst, workflowDrop, workflowGroups } from "./graph";
import { workflowsHref } from "@/lib/route";
import { KindBadge } from "./states";
import { DRAG_NODE } from "./WorkflowGraph";

/** Dropdown button that creates a copy of any workflow via `copyId` and opens it with `copyHref`. */
export function StartFromCopyMenu({
  workflows,
  project = null,
  disabled = false,
  confirmLeave,
}: {
  workflows: readonly Workflow[];
  project?: string | null;
  disabled?: boolean;
  confirmLeave?: () => boolean;
}) {
  const queryClient = useQueryClient();
  const copy = useMutation({
    mutationFn: (source: Workflow): Promise<Workflow> => {
      const id = copyId(source.id, workflows.map((w) => w.id));
      return api.saveWorkflow({ ...fileOf(source), id, name: `${source.name} copy`, copiedFrom: { id: source.id } as Workflow["copiedFrom"] });
    },
    onSuccess: async (made) => {
      await queryClient.invalidateQueries({ queryKey: ["workflows"] });
      window.location.hash = copyHref(made.id, null, null, project);
    },
  });
  const groups = workflowGroups(workflows.filter((w) => !w.prep));
  return (
    <div className="space-y-1">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            disabled={disabled || copy.isPending || groups.length === 0}
            className="tc w-full rounded-md border border-dashed px-2 py-1.5 text-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
          >
            {copy.isPending ? "Copying…" : "Start from a copy"}
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="max-h-80 w-60 overflow-y-auto">
          {groups.map((g, gi) => (
            <DropdownMenuGroup key={g.key}>
              {gi > 0 && <DropdownMenuSeparator />}
              <DropdownMenuLabel>{g.title}</DropdownMenuLabel>
              {g.list.map((w) => (
                <DropdownMenuItem
                  key={w.id}
                  onSelect={() => {
                    if (confirmLeave && !confirmLeave()) return;
                    copy.mutate(w);
                  }}
                >
                  <span className="truncate">{w.name}</span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuGroup>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      {copy.isError && <p role="alert" className="text-xs text-destructive">{explain(copy.error).detail}</p>}
    </div>
  );
}

type Drop = { id: string; params?: Record<string, unknown> };
const TABS = ["Library", "Nodes", "Workflows"] as const;

/** A row that drags onto the graph (its payload is the drop as JSON) and has a + that adds the same for the keyboard. */
function Row({ drop, title, about, onAdd, unavailable }: { drop: Drop; title: string; about?: string; onAdd: (d: Drop) => void; unavailable?: string }) {
  return (
    <li className="flex items-stretch gap-1">
      <button
        draggable
        onDragStart={(e) => {
          e.dataTransfer.setData(DRAG_NODE, JSON.stringify(drop));
          e.dataTransfer.effectAllowed = "copy";
        }}
        onClick={() => onAdd(drop)}
        title={unavailable ? `Can't run on this machine: ${unavailable}` : (about ?? title)}
        className={cn(unavailable && "opacity-50", "min-w-0 flex-1 cursor-grab rounded-md border bg-card px-2 py-1.5 text-left outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring")}
      >
        <span className="tc block text-xs">{title}</span>
        {about && <span className="line-clamp-2 text-[10px] leading-snug text-muted-foreground">{about}</span>}
        {unavailable && <span className="tc block text-[10px] leading-snug text-destructive">Can't run here: {unavailable}</span>}
      </button>
      <button aria-label={`Add ${title}`} onClick={() => onAdd(drop)} className="rounded-md border px-2 text-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring">
        +
      </button>
    </li>
  );
}

function LibraryTab({ onAdd, project }: { onAdd: (d: Drop) => void; project: string | null }) {
  const [q, setQ] = useState("");
  // ponytail: compositions stay out until a pinned composition source node exists (285).
  const library = useQuery({ queryKey: ["library", q], queryFn: () => api.library(q.trim() || undefined), retry: retryReach });
  // Opened from a project (`?project=`): its footage first, the folders whose project matches, then the recordings it picked from other folders.
  const projects = useQuery({ queryKey: ["projects"], queryFn: api.projects, retry: retryReach, staleTime: 15_000, enabled: !!project });
  const picked = (projects.data?.projects.find((p) => p.name === project)?.picks ?? []).flatMap((k) => (k.kind === "recording" ? k.recording : []));
  const { mine, rest } = projectFirst((library.data?.folders ?? []).filter((f) => f.recordings.length > 0), project);
  const folder = (f: (typeof mine)[number]) => (
    <section key={f.name} className="space-y-1">
      <h3 className="legend">{f.name}</h3>
      <ul className="space-y-1">
        {f.recordings.map((r) => (
          <Row key={r.path} drop={clipsDrop(r.path)} title={r.file} about={`Clips · ${r.path}`} onAdd={onAdd} />
        ))}
      </ul>
    </section>
  );
  return (
    <>
      <input type="search" aria-label="Search the library" placeholder="Search recordings" value={q} onChange={(e) => setQ(e.target.value)} className="w-full rounded-md border bg-background px-2 py-1 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring" />
      {library.isError && <p className="text-xs text-destructive">The library didn't load.</p>}
      {project && <p className="tc text-[11px] text-muted-foreground">{mine.length > 0 || picked.length > 0 ? `Footage in ${project} first` : `No footage in ${project} yet`}</p>}
      {mine.map(folder)}
      {picked.length > 0 && (
        <section className="space-y-1">
          <h3 className="legend">Picked for {project}</h3>
          <ul className="space-y-1">
            {picked.map((path) => (
              <Row key={path} drop={clipsDrop(path)} title={path.split("/").slice(1).join("/")} about={`Clips · ${path}`} onAdd={onAdd} />
            ))}
          </ul>
        </section>
      )}
      {project && (mine.length > 0 || picked.length > 0) && rest.length > 0 && <p className="legend border-t pt-2">Everything else</p>}
      {rest.map(folder)}
      {library.data?.folders.every((f) => f.recordings.length === 0) && <p className="text-xs text-muted-foreground">No recordings.</p>}
    </>
  );
}

/**
 * The left aside: tabs of what can be put on the graph. Library (a recording becomes a Clips source pinned to it), Nodes (`GET /api/nodes` by kind (Native, Prompt, Gate, Output), less what the engine flags `hidden`: glue, old names and prep's parts) and Workflows (a saved or built-in one becomes a Workflow node, but not the one being edited). A drag or a + adds a step.
 */
function NodeGroups({ rows, onAdd }: { rows: readonly WorkflowNode[]; onAdd: (d: Drop) => void }) {
  return (
    <>
      {kindGroups(rows).map((g) => (
        <section key={g.key} className="space-y-1">
          <h3 className="flex items-center gap-2">
            <span className="legend">{g.label}</span>
            {g.kind && <KindBadge kind={g.kind} only />}
          </h3>
          <ul className="space-y-1">
            {g.nodes.map((n) => (
              <Row key={n.id} drop={{ id: n.id }} title={paletteName(n, n.id)} about={aboutParts(n.about).first} onAdd={onAdd} unavailable={n.runs && !n.runs.ok ? n.runs.why : undefined} />
            ))}
          </ul>
        </section>
      ))}
    </>
  );
}

export function Palette({ nodes, workflows, editing, project = null, onAdd, onNew, onLeave, newPending = false, prep = false, className }: { nodes: readonly WorkflowNode[]; workflows: readonly Workflow[]; editing: string; project?: string | null; onAdd: (drop: Drop) => void; onNew?: () => void; onLeave?: (e: { preventDefault: () => void }) => void; newPending?: boolean; prep?: boolean; className?: string }) {
  const tabs = prep ? TABS.filter((t) => t !== "Library") : TABS;
  const [tab, setTab] = useState<(typeof TABS)[number]>(project && !prep ? "Library" : "Nodes");
  // Inside a Prep workflow only prep's own parts can be added (501); anywhere else they are not on the shelf.
  const { rows: shelf, prepParts } = paletteNodes(nodes);
  const rows = prep ? prepParts : shelf;
  const projectKind = useProjectKind(project);
  const { suited, other } = bySuit(rows, projectKind);
  return (
    <aside aria-label="Palette" className={cn("flex max-h-[45vh] w-full shrink-0 flex-col border-b bg-card/30 md:max-h-none md:w-60 md:border-b-0 md:border-r", className)}>
      <div role="tablist" className="flex gap-3 border-b px-3 py-2">
        {tabs.map((t) => (
          <button key={t} role="tab" aria-selected={t === tab} onClick={() => setTab(t)} className={t === tab ? "legend text-foreground" : "legend"}>
            {t}
          </button>
        ))}
      </div>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-3">
        {tab === "Library" && <LibraryTab onAdd={onAdd} project={project} />}
        {tab === "Workflows" && (
          <>
            <div className="grid grid-cols-2 gap-1.5">
              {onNew && (
                <button type="button" disabled={newPending} onClick={onNew} className="tc w-full rounded-md border border-dashed px-2 py-1.5 text-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50">
                  + New workflow
                </button>
              )}
              <StartFromCopyMenu
                workflows={workflows}
                project={project}
                confirmLeave={() => {
                  if (!onLeave) return true;
                  let blocked = false;
                  onLeave({ preventDefault: () => { blocked = true; } });
                  return !blocked;
                }}
              />
            </div>
            {/* Yours first, then built-ins by tag (580). Each card says its one-line summary and opens in the graph, where the long about is; the + puts it in the one being edited as a Workflow step (not itself). */}
            {workflowGroups(workflows).map((sec) => (
                <section key={sec.key} aria-label={sec.title} className="space-y-1">
                  <h3 className="legend">{sec.title}</h3>
                  <ul className="space-y-1">
                    {sec.list.map((w) => (
                      <li key={w.id} className="flex items-stretch gap-1">
                        <a
                          href={workflowsHref(w.id) + (project ? `?project=${encodeURIComponent(project)}` : "")}
                          onClick={w.id === editing ? (e) => e.preventDefault() : onLeave}
                          aria-current={w.id === editing ? "page" : undefined}
                          title={w.about ? aboutParts(w.about).first : w.name}
                          className={cn("min-w-0 flex-1 rounded-md border bg-card px-2 py-1.5 text-left outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring", w.id === editing && "bg-accent")}
                        >
                          <span className="tc block text-xs">{w.name}</span>
                          <span className="line-clamp-2 text-[10px] leading-snug text-muted-foreground">{w.summary ?? (w.about ? aboutParts(w.about).first : `${w.nodes.length} steps`)}</span>
                        </a>
                        {w.id !== editing && !prep && (
                          <button aria-label={`Add ${w.name} as a step`} onClick={() => onAdd(workflowDrop(w.id))} className="rounded-md border px-2 text-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring">
                            +
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
          </>
        )}
        {tab === "Nodes" && <NodeGroups rows={suited} onAdd={onAdd} />}
        {tab === "Nodes" && other.length > 0 && (
          <details className="space-y-1">
            <summary className="legend cursor-pointer">Other kinds</summary>
            <div className="space-y-4 pt-2">
              <NodeGroups rows={other} onAdd={onAdd} />
            </div>
          </details>
        )}
      </div>
    </aside>
  );
}
