import { useMemo, type FC } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ListOrdered, MousePointer2, Type, Volume2, type LucideIcon } from "lucide-react";
import type { CompositionDetail, Line } from "@homestudio/contract/api";
import { api, retryReach, type PlacedLine } from "@/lib/api";
import { cn } from "@/lib/utils";
import { inSpan, Row, useAxis, useViewSpan } from "../../recipe-editor/timeline";
import { packRows } from "../kinds";
import type { LaneContext, LaneDef } from "../lanes";
import { itemOf } from "../selection";
import { useStudio } from "../studio-context";
import { useSnapPoints } from "../timeline-dnd";
import { TrackLabel } from "../tracks";
import { useOptionalLaneHost } from "./host";
import { isStretch, LINE_KINDS, lineFrames, linePickId, linesOfKind, placedLinesKey } from "./lines";

/**
 * Generic timeline lane factory for placed composition lines (`GET /api/compositions/:name/script/lines`).
 * Steps, actions, and sounds each register one lane sharing the single `['placed-lines', name, head]` query.
 */

const ROW_H = 22;
const NO_LINES: PlacedLine[] = [];

const LINE_LOOK: Record<Line["kind"], { color: string; icon: LucideIcon }> = {
  step: { color: "var(--chart-4)", icon: ListOrdered },
  action: { color: "var(--chart-1)", icon: MousePointer2 },
  sound: { color: "var(--chart-2)", icon: Volume2 },
  word: { color: "var(--foreground)", icon: Type },
};

/** Shared React Query hook reading all placed line kinds once per composition change. */
export function usePlacedLines(name: string, detail: CompositionDetail) {
  return useQuery({
    queryKey: placedLinesKey(name, detail.history?.head),
    queryFn: () => api.compositionLines(name, LINE_KINDS),
    staleTime: Infinity,
    placeholderData: keepPreviousData,
    retry: retryReach,
  });
}

/** Creates a `LaneDef` drawing placed lines of `kind`: stretches as labelled blocks, short events as diamonds. */
export function linesLane(kind: Line["kind"], label: string): LaneDef {
  // No colon in `id`: `selection.ts` splits `item:<lane>:<id>` on the first two colons.
  const id = `lines-${kind}`;
  const look = LINE_LOOK[kind];
  const Icon = look.icon;

  const Rows: FC<{ ctx: LaneContext }> = () => {
    const { name, detail, fps, seek } = useStudio();
    const host = useOptionalLaneHost();
    const pick = host?.pick ?? null;
    const setPick = host?.setPick;
    const query = usePlacedLines(name, detail);
    const items = useMemo(() => linesOfKind(query.data ?? NO_LINES, kind), [query.data]);
    const frames = useMemo(() => lineFrames(items, fps), [items, fps]);
    useSnapPoints(`lines:${kind}`, frames);

    const rows = useMemo(
      () =>
        packRows(items, (l) => {
          const from = Math.round(l.at * fps);
          return { from, to: Math.max(from + 1, Math.round(l.until * fps)) };
        }),
      [items, fps],
    );
    const a = useAxis();
    const view = useViewSpan();
    const pickedId = itemOf(pick, id);

    return (
      <>
        {rows.map((row, rowIndex) => {
          const visible =
            view.to === Infinity
              ? row
              : row.filter((l) => {
                  const from = Math.round(l.at * fps);
                  const to = Math.max(from + 1, Math.round(l.until * fps));
                  return inSpan(a, view, from, to) || pickedId === linePickId(l);
                });
          return (
            <Row
              key={rowIndex}
              h={ROW_H}
              label={rowIndex === 0 ? <TrackLabel icon={Icon}>{label}</TrackLabel> : <span />}
              group={rowIndex === 0 ? label : `${label}, row ${rowIndex + 1}`}
              className={rowIndex < rows.length - 1 ? "border-b-0" : undefined}
            >
              {visible.map((line) => {
                const fromFrame = Math.round(line.at * fps);
                const toFrame = Math.max(fromFrame + 1, Math.round(line.until * fps));
                const left = a.x(fromFrame);
                const pickId = linePickId(line);
                const picked = pickedId === pickId;
                const onSelect = () => {
                  seek(fromFrame);
                  setPick?.({ kind: "item", lane: id, id: pickId });
                };
                if (isStretch(line)) {
                  const width = Math.max(4, a.x(toFrame) - left - 1);
                  return (
                    <button
                      key={`${pickId}@${line.at}`}
                      type="button"
                      aria-pressed={picked}
                      title={`${line.text} · ${line.at.toFixed(2)}–${line.until.toFixed(2)}s`}
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={onSelect}
                      style={{
                        left,
                        width,
                        top: 2,
                        height: ROW_H - 4,
                        background: `color-mix(in oklch, ${look.color} ${picked ? 42 : 24}%, transparent)`,
                        borderColor: look.color,
                      }}
                      className={cn(
                        "tc absolute flex items-center overflow-hidden rounded-[3px] border-l-2 px-1 text-left text-[10px] text-foreground/90 outline-none transition-colors hover:brightness-110 focus-visible:ring-1 focus-visible:ring-ring",
                        picked && "ring-1 ring-primary",
                      )}
                    >
                      <span className="truncate">{line.text}</span>
                    </button>
                  );
                }
                return (
                  <button
                    key={`${pickId}@${line.at}`}
                    type="button"
                    aria-pressed={picked}
                    title={`${line.text} · ${line.at.toFixed(2)}s`}
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={onSelect}
                    style={{ left: left - 4, top: 0, height: ROW_H }}
                    className={cn(
                      "group/line absolute flex max-w-[160px] items-center gap-1 rounded px-0.5 text-left text-[10px] text-foreground/85 outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring",
                      picked && "text-foreground ring-1 ring-primary",
                    )}
                  >
                    <span
                      aria-hidden
                      className="size-2 shrink-0 rotate-45 rounded-[1px] transition-transform group-hover/line:scale-110"
                      style={{ background: look.color }}
                    />
                    <span className="tc truncate">{line.text}</span>
                  </button>
                );
              })}
            </Row>
          );
        })}
      </>
    );
  };

  return {
    id,
    group: "tracks",
    label,
    height: ROW_H,
    visible: (ctx) => !!ctx.lineKinds?.has(kind),
    empty: () => false,
    Rows,
  };
}
