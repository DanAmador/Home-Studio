import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Plus, RotateCcw, Trash2 } from "lucide-react";
import type { ClipCopyEdit, CompositionAboutEdit, CompositionDetail, CompositionShot } from "@homestudio/contract/api";
import { MadeBy } from "@/components/MadeBy";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { api } from "@/lib/api";
import { LANGUAGES } from "@/lib/format";
import { Panel } from "./shell";
import { useSimpleShow } from "./studio-context";

/**
 * What a composition is for (HomeStudio#83), kept in its index.html's head: its title, the owner's answer
 * to "what is this video for?", the language its captions and cards are in, and free meta for whoever
 * composes it. And a scene's clip copy: its title and what it shows, its shot's unless the scene says its own.
 */

type Run = (work: () => Promise<CompositionDetail>) => Promise<CompositionDetail | null>;

const FIELD = "h-7 text-xs md:text-xs";

/** Text that's saved when it's left or Enter is pressed, and only when it changed. */
function Committed({ value, onCommit, placeholder, label, area, disabled, className }: { value: string; onCommit: (v: string) => void; placeholder?: string; label: string; area?: boolean; disabled?: boolean; className?: string }) {
  const [draft, setDraft] = useState(value);
  const [was, setWas] = useState(value);
  if (value !== was) {
    setWas(value);
    setDraft(value);
  }
  const commit = () => {
    if (draft.trim() !== value.trim()) onCommit(draft);
  };
  const common = { value: draft, placeholder, disabled, "aria-label": label, onBlur: commit, onChange: (e: { target: { value: string } }) => setDraft(e.target.value) };
  return area ? (
    <Textarea {...common} rows={2} className={className ?? "min-h-12 text-xs md:text-xs"} onKeyDown={(e) => e.key === "Enter" && (e.metaKey || e.ctrlKey) && (e.currentTarget as HTMLTextAreaElement).blur()} />
  ) : (
    <Input {...common} className={className ?? FIELD} onKeyDown={(e) => e.key === "Enter" && (e.currentTarget as HTMLInputElement).blur()} />
  );
}

/** Its edits, newest first, each with what made it (352): opened on demand, read again as its history moves. */
function History({ name, head }: { name: string; head: string | null }) {
  const [open, setOpen] = useState(false);
  const log = useQuery({ queryKey: ["history", name, head], queryFn: () => api.history(name, 30), enabled: open });
  return (
    <details className="text-[11px]" onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}>
      <summary className="cursor-pointer text-muted-foreground hover:text-foreground">History{log.data ? ` · ${log.data.total} changes` : ""}</summary>
      {log.isPending && open && <p className="text-muted-foreground">Reading…</p>}
      <ol className="mt-1 max-h-56 space-y-1 overflow-y-auto" aria-label={`The history of ${name}`}>
        {[...(log.data?.entries ?? [])].reverse().map((e) => (
          <li key={e.id} className="border-l-2 border-border pl-2">
            <p className="break-words">{e.kind === "edit" ? e.label : `${e.kind} ${e.label}`}</p>
            <MadeBy madeBy={e.madeBy} className="text-[10.5px]" verb={e.kind === "undo" ? "Undone" : e.kind === "redo" ? "Redone" : "Made"} />
          </li>
        ))}
      </ol>
    </details>
  );
}

/** The composition's title, what it's for, its language and its meta; read only for a brought-in project. */
export function AboutPanel({ detail, run }: { detail: CompositionDetail; run: Run }) {
  const locked = !!detail.source;
  const simpleShow = useSimpleShow();
  const set = (edit: CompositionAboutEdit) => void run(() => api.setAbout(detail.name, edit));
  const meta = Object.entries(detail.meta);
  const [key, setKey] = useState("");
  const [value, setValue] = useState("");
  const add = () => {
    const k = key.trim().toLowerCase().replace(/[^a-z0-9_.-]+/g, "-");
    if (!k || !value.trim()) return;
    set({ meta: { ...detail.meta, [k]: value.trim() } });
    setKey("");
    setValue("");
  };
  return (
    <Panel title="What it's for">
      <MadeBy madeBy={detail.madeBy} missing />
      <History name={detail.name} head={detail.history?.head ?? null} />
      <label className="block space-y-1">
        <span className="text-[11px] text-muted-foreground">Title</span>
        <Committed label="Title" value={detail.title} disabled={locked} onCommit={(title) => set({ title })} />
      </label>
      <label className="block space-y-1">
        <span className="text-[11px] text-muted-foreground">What is this video for?</span>
        <Committed area label="What is this video for?" value={detail.about} disabled={locked} placeholder="What it is for" onCommit={(about) => set({ about })} />
      </label>
      <label className="flex items-center gap-2">
        <span className="text-[11px] text-muted-foreground" title="The language its captions and cards are written in (a BCP 47 tag: en, de, es-MX)">Language</span>
        <Committed label="Language" value={detail.language} disabled={locked} className={`${FIELD} tc w-24`} onCommit={(language) => language.trim() && set({ language: language.trim() })} />
        <span className="flex flex-wrap gap-1">
          {!locked &&
            LANGUAGES.filter((l) => l !== detail.language).slice(0, 5).map((l) => (
              <button key={l} type="button" className="tc rounded border px-1 text-[10px] text-muted-foreground hover:text-foreground" onClick={() => set({ language: l })}>
                {l}
              </button>
            ))}
        </span>
      </label>
      {!simpleShow && (
      <div className="space-y-1">
        <span className="text-[11px] text-muted-foreground" title="Free facts for whoever composes it: its product, its channel">Meta</span>
        {meta.map(([k, v]) => (
          <div key={k} className="flex items-center gap-1.5">
            <span className="tc w-24 shrink-0 truncate text-[11px]" title={k}>
              {k}
            </span>
            <Committed label={`Meta ${k}`} value={v} disabled={locked} onCommit={(next) => set({ meta: { ...detail.meta, [k]: next.trim() } })} />
            {!locked && (
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={`Take ${k} out`}
                className="hover:text-destructive"
                onClick={() => set({ meta: Object.fromEntries(meta.filter(([x]) => x !== k)) })}
              >
                <Trash2 />
              </Button>
            )}
          </div>
        ))}
        {!locked && (
          <form
            className="flex items-center gap-1.5"
            onSubmit={(e) => {
              e.preventDefault();
              add();
            }}
          >
            <Input value={key} onChange={(e) => setKey(e.target.value)} placeholder="key" aria-label="New meta key" className={`${FIELD} tc w-24 shrink-0`} />
            <Input value={value} onChange={(e) => setValue(e.target.value)} placeholder="value" aria-label="New meta value" className={FIELD} />
            <Button type="submit" size="icon-sm" variant="ghost" aria-label="Add the meta fact" disabled={!key.trim() || !value.trim()}>
              <Plus />
            </Button>
          </form>
        )}
      </div>
      )}
    </Panel>
  );
}

/** A scene's clip copy: what its shot's manifest says, and the scene's own over it. */
export function ClipCopyPanel({ detail, scene, run }: { detail: CompositionDetail; scene: CompositionShot; run: Run }) {
  const locked = !!detail.source;
  const set = (edit: ClipCopyEdit) => void run(() => api.setClipCopy(detail.name, scene.slot, edit));
  const { shot, scene: own } = scene.copyOf;
  const shotSays = (v: string | null) => (v ? `${v} (its shot's)` : "Its shot says none");
  return (
    <Panel
      title="Title and description"
      fold={{ summary: own.title ?? shot.title ?? "no title" }}
      action={
        !locked && (own.title || own.about) ? (
          <Button size="xs" variant="ghost" className="text-muted-foreground" onClick={() => set({ title: null, about: null })} title="Use what its shot's manifest says">
            <RotateCcw className="size-3" /> Its shot's
          </Button>
        ) : undefined
      }
    >
      <Committed label="Title" value={own.title ?? ""} placeholder={shotSays(shot.title)} disabled={locked} onCommit={(title) => set({ title: title.trim() || null })} />
      <Committed area label="Description" value={own.about ?? ""} placeholder={shotSays(shot.about)} disabled={locked} onCommit={(about) => set({ about: about.trim() || null })} />
    </Panel>
  );
}
