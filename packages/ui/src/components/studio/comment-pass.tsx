import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bot, Square } from "lucide-react";
import type { CommentPass, CommentPassEntry } from "@homestudio/contract/api";
import { SettingsSheet } from "@/components/Header";
import { Button as PartButton, Notice } from "@/components/parts";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { api, explain, retryReach } from "@/lib/api";
import { cn } from "@/lib/utils";

/**
 * "Work comments": runs a pass over the composition's open comments (the owner spoke last) by the assistant
 * chosen in Settings with the project's /work-comments, and shows everything it does as it goes: what it says, each
 * tool it calls, each group's (subagent's) work under its label, errors, the groups' reports and the end.
 * One pass runs at a time; the button reopens the running one, else the last. An assistant that can't do a pass says so in the
 * start button's place, with Settings beside it.
 */

const STATE: Record<CommentPass["state"], string> = { running: "running", done: "done", failed: "failed", stopped: "stopped" };
const when = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });

/** A colour per group, the same one each time it speaks. */
function hue(who: string): number {
  let h = 0;
  for (const c of who) h = (h * 31 + c.charCodeAt(0)) % 360;
  return h;
}

function Entry({ e }: { e: CommentPassEntry }) {
  const group = e.who !== "pass";
  return (
    <li className={cn("flex gap-2 py-1 text-[12px] leading-snug", group && "pl-3")}>
      <span className="tc w-24 shrink-0 whitespace-nowrap pt-px text-[12px] text-muted-foreground">{when(e.at)}</span>
      <div className="min-w-0 flex-1">
        {group && (
          <span className="tc mr-1.5 rounded px-1 py-px text-[12px]" style={{ background: `oklch(0.42 0.09 ${hue(e.who)})`, color: "white" }}>
            {e.who}
          </span>
        )}
        {e.kind === "text" && <span className="whitespace-pre-wrap">{e.text}</span>}
        {e.kind === "tool" && <span className="tc break-all text-[12px] text-muted-foreground">{e.text}</span>}
        {e.kind === "error" && <span className="tc break-all text-[12px] text-destructive">{e.text}</span>}
        {e.kind === "report" && <div className="mt-1 whitespace-pre-wrap rounded-md border bg-white/[0.03] px-2 py-1.5">{e.text}</div>}
      </div>
    </li>
  );
}

/** The pass for `name`: how many comments are waiting, whether one runs, how to open its sheet, and the sheet to draw once (the Comments menu holds the button). */
export function useCommentPass(name: string) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [settings, setSettings] = useState(false);
  const producers = useQuery({ queryKey: ["producers"], queryFn: api.producers, retry: retryReach, enabled: settings });
  const threads = useQuery({ queryKey: ["threads", name], queryFn: () => api.threads(name), retry: retryReach });
  const passes = useQuery({ queryKey: ["comment-passes"], queryFn: () => api.commentPasses(), retry: retryReach });
  const running = passes.data?.passes.find((p) => p.state === "running") ?? null;
  const [shownId, setShownId] = useState<string | null>(null);
  const id = shownId ?? running?.id ?? passes.data?.passes[0]?.id ?? null;
  const pass = useQuery({ queryKey: ["comment-pass", id], queryFn: () => api.commentPass(id!), enabled: !!id && open, retry: retryReach });
  const start = useMutation({
    mutationFn: () => api.startCommentPass(name),
    onSuccess: (p) => {
      setError(null);
      setShownId(p.id);
      queryClient.setQueryData(["comment-pass", p.id], p);
      void queryClient.invalidateQueries({ queryKey: ["comment-passes"] });
    },
    onError: (e) => {
      setError(explain(e).detail);
      void queryClient.invalidateQueries({ queryKey: ["comment-passes"] });
    },
  });
  const stop = useMutation({ mutationFn: (pid: string) => api.stopCommentPass(pid) });
  const todo = threads.data?.threads.length ?? 0;

  // Follows the end of the pass as it streams, unless the owner has scrolled up to read.
  const list = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const count = pass.data?.entries.length ?? 0;
  useEffect(() => {
    const el = list.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [count, open]);

  const groups = useMemo(() => [...new Set((pass.data?.entries ?? []).map((e) => e.who).filter((w) => w !== "pass"))], [pass.data]);
  const p = pass.data;
  const agent = passes.data?.agent ?? "your assistant";
  const cannot = running ? null : (passes.data?.cannot ?? null);
  // The assistant may have been changed or signed in to in there.
  const onSettings = (now: boolean) => {
    setSettings(now);
    if (now) return;
    setError(null);
    void queryClient.invalidateQueries({ queryKey: ["comment-passes"] });
  };

  const sheet = (
    <>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="right" className="flex w-[min(640px,100vw)] max-w-none flex-col gap-0 p-0 sm:max-w-none">
          <SheetHeader className="border-b px-4 py-3">
            <SheetTitle className="flex items-center gap-2 text-sm">
              <Bot className="size-4" /> Comment pass
              {p && <span className={cn("tc rounded px-1.5 text-[12px]", p.state === "running" ? "bg-primary text-primary-foreground" : p.state === "done" ? "bg-emerald-600/80 text-white" : "bg-destructive/80 text-white")}>{STATE[p.state]}</span>}
            </SheetTitle>
            <SheetDescription className="text-xs">
              {p ? `${p.agent} · ${p.composition ?? "every composition"} · started ${when(p.startedAt)}${p.endedAt ? ` · ended ${when(p.endedAt)}` : ""}${p.costUsd !== undefined ? ` · $${p.costUsd.toFixed(2)}` : ""}${groups.length ? ` · ${groups.length} ${groups.length === 1 ? "group" : "groups"}` : ""}` : `${todo} open ${todo === 1 ? "comment needs" : "comments need"} work on ${name}.`}
            </SheetDescription>
            {cannot && <Notice title={cannot} action={<PartButton onClick={() => onSettings(true)}>Open Settings</PartButton>} />}
            <div className="flex gap-2 pt-1 empty:hidden">
              {cannot ? null : running ? (
                <Button size="sm" variant="outline" className="h-7 gap-1.5 text-xs" disabled={stop.isPending} onClick={() => stop.mutate(running.id)}>
                  <Square className="size-3" /> Stop
                </Button>
              ) : (
                <Button size="sm" className="h-7 gap-1.5 text-xs" disabled={start.isPending || todo === 0} onClick={() => start.mutate()}>
                  <Bot className="size-3.5" /> {todo ? `Work ${todo} open ${todo === 1 ? "comment" : "comments"}` : "Nothing to work"}
                </Button>
              )}
              {passes.data && passes.data.passes.length > 1 && (
                <select className="h-7 rounded-md border bg-transparent px-2 text-xs" value={id ?? ""} onChange={(e) => setShownId(e.target.value)} aria-label="Earlier passes">
                  {passes.data.passes.map((x) => (
                    <option key={x.id} value={x.id}>
                      {when(x.startedAt)} · {x.composition ?? "all"} · {STATE[x.state]}
                    </option>
                  ))}
                </select>
              )}
            </div>
            {error && error !== cannot && <p className="text-xs text-destructive">{error}</p>}
          </SheetHeader>
          <div
            ref={list}
            className="min-h-0 flex-1 overflow-y-auto px-4 py-2"
            onScroll={(e) => {
              const el = e.currentTarget;
              pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
            }}
          >
            {!p && !cannot && <p className="py-6 text-center text-xs text-muted-foreground">No pass yet. Start one to have {agent} answer the open comments; you can read every step here.</p>}
            {p && (
              <ul className="divide-y divide-white/5">
                {p.entries.map((e, i) => (
                  <Entry key={i} e={e} />
                ))}
              </ul>
            )}
            {p?.outcome && p.state !== "running" && p.outcome !== p.entries[p.entries.length - 1]?.text && <div className={cn("my-3 whitespace-pre-wrap rounded-md border px-3 py-2 text-[12px]", p.state === "done" ? "border-emerald-600/50" : "border-destructive/60")}>{p.outcome}</div>}
          </div>
        </SheetContent>
      </Sheet>
      {settings && <SettingsSheet open onOpenChange={onSettings} producers={producers.data ?? []} producer={null} />}
    </>
  );
  return { todo, running: !!running, openSheet: () => setOpen(true), sheet };
}
