import { memo } from "react";
import { ChevronsDownUp, ChevronsUpDown, Crosshair } from "lucide-react";
import type { ScriptMoment } from "@homestudio/contract/api";
import { cn } from "@/lib/utils";
import { filtered, KINDS, type ScriptSource, type ScriptView, setFollow, shownCount, soloSource, toggleKind, toggleSource, resetFilters } from "./script-view";

/** What each kind of line is called on its chip. */
const KIND_LABEL: Record<ScriptMoment["kind"], string> = { sentence: "Said", step: "Steps", action: "Actions", beat: "Beats", mark: "Marks", comment: "Comments" };

/**
 * The Script's filter bar: one chip per source (coloured as its lines' edge is; a click shows or hides it,
 * ⌥-click shows only that one), the kinds, how many sources are shown with a reset, and
 * follow mode, collapse all and expand all. It holds no state of its own: `view` is the tab's, kept per composition.
 */
export const ScriptFilterBar = memo(function ScriptFilterBar({
  sources,
  view,
  setView,
  comments,
  collapse,
  expand,
  folds,
}: {
  sources: readonly ScriptSource[];
  view: ScriptView;
  setView: (change: (v: ScriptView) => ScriptView) => void;
  /** Comment mode is on: comments are a kind too. */
  comments: boolean;
  collapse: () => void;
  expand: () => void;
  /** Whether there is anything to fold: a Script with scenes. */
  folds: boolean;
}) {
  const keys = sources.map((s) => s.key);
  const { shown, of } = shownCount(view, sources);
  return (
    <div className="shrink-0 space-y-1.5 border-b border-white/5 px-2 py-1.5">
      <div className="flex flex-wrap gap-1" role="group" aria-label="Sources">
        {sources.map((s) => {
          const off = view.hiddenSources.includes(s.key);
          return (
            <span key={s.key} className={cn("inline-flex items-center overflow-hidden rounded-full border text-[10.5px] leading-none", off ? "border-white/10 text-muted-foreground" : "border-white/20 text-foreground")}>
              <button
                type="button"
                aria-pressed={!off}
                title={`${off ? "Show" : "Hide"} ${s.label} (⌥-click: only ${s.label})`}
                onClick={(e) => setView((v) => (e.altKey ? soloSource(v, s.key, keys) : toggleSource(v, s.key)))}
                className="inline-flex items-center gap-1 py-1 pl-1.5 pr-1 outline-none hover:bg-accent/60 focus-visible:ring-1 focus-visible:ring-ring"
              >
                <span aria-hidden className="size-1.5 rounded-full" style={{ background: off ? "transparent" : s.color, boxShadow: `inset 0 0 0 1px ${s.color}` }} />
                <span className={cn("max-w-[8rem] truncate", off && "line-through")}>{s.label}</span>
              </button>
            </span>
          );
        })}
      </div>
      <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Kinds">
        {KINDS.filter((k) => k !== "comment" || comments).map((k) => {
          const off = view.hiddenKinds.includes(k);
          return (
            <button
              key={k}
              type="button"
              aria-pressed={!off}
              onClick={() => setView((v) => toggleKind(v, k))}
              className={cn("rounded px-1.5 py-0.5 text-[10.5px] outline-none hover:bg-accent/60 focus-visible:ring-1 focus-visible:ring-ring", off ? "text-muted-foreground line-through" : "bg-accent/40 text-foreground")}
            >
              {KIND_LABEL[k]}
            </button>
          );
        })}
      </div>
      <div className="flex items-center gap-1 text-[10.5px] text-muted-foreground">
        {filtered(view) || shown !== of ? (
          <>
            <span role="status">
              Showing {shown} of {of} {of === 1 ? "source" : "sources"}
            </span>
            <button type="button" onClick={() => setView(resetFilters)} className="rounded px-1 py-0.5 text-primary outline-none hover:bg-accent/60 focus-visible:ring-1 focus-visible:ring-ring">
              Reset
            </button>
          </>
        ) : (
          <span>All sources</span>
        )}
        <span className="flex-1" />
        <button
          type="button"
          aria-pressed={view.follow}
          title={view.follow ? "Following the scene playing: stop following" : "Follow the scene playing: it opens and the others fold"}
          onClick={() => setView((v) => setFollow(v, !v.follow))}
          className={cn("inline-flex items-center gap-0.5 rounded px-1 py-0.5 outline-none hover:bg-accent/60 focus-visible:ring-1 focus-visible:ring-ring", view.follow && "text-primary")}
        >
          <Crosshair className="size-3" />
          Follow
        </button>
        {folds && (
          <>
            <button type="button" title="Fold every scene" aria-label="Collapse all" onClick={collapse} className="rounded p-1 outline-none hover:bg-accent/60 focus-visible:ring-1 focus-visible:ring-ring">
              <ChevronsDownUp className="size-3" />
            </button>
            <button type="button" title="Open every scene" aria-label="Expand all" onClick={expand} className="rounded p-1 outline-none hover:bg-accent/60 focus-visible:ring-1 focus-visible:ring-ring">
              <ChevronsUpDown className="size-3" />
            </button>
          </>
        )}
      </div>
    </div>
  );
});
