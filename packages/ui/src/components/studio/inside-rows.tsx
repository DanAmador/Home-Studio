import { useMemo, useRef, useState } from "react";
import { useDraggable } from "@dnd-kit/core";
import { useQuery } from "@tanstack/react-query";
import { CornerDownRight, Layers, SquareMousePointer, Trash2 } from "lucide-react";
import type { CompositionDetail } from "@homestudio/contract/api";
import { sceneOf } from "@homestudio/contract/scenes";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import { useElementPicks } from "./element-editing";
import { Row, useAxis } from "../recipe-editor/timeline";
import { packRows } from "./kinds";
import { hostSrc, type Inner, type Level, parseInner, fileUrl } from "./inside";
import type { Run } from "./composition-helpers";
import { retimeEdit } from "./scene-retime";
import { crumbsOf, sceneLevel } from "./scene-level";
import { type DragData, useStudioDnd } from "./timeline-dnd";
import { CrumbSep } from "./shell";
import { ItemMenu } from "./studio-toolbar";
import { TrackLabel } from "./tracks";
import { keysOf } from "./keys";

/**
 * A scene gone into on the studio's timeline (double-click): the levels of the path, each read from
 * its sub-composition's file as the player serves it, so a brought-in or hand-written scene shows
 * what it plays as well as one HomeStudio wrote.
 */



async function read(url: string): Promise<string> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  return r.text();
}

/**
 * The levels of `path`, outermost first: the holding scenes it goes into from the tree, with no fetch, then the
 * scene it reaches there and the elements inside it read from their files (a step that names nothing it can go
 * into ends the path there). The files are read again when `version` (the player document's) moves.
 */
export function useInside(detail: CompositionDetail | undefined, path: string[], version: string | number): Level[] {
  const level = detail ? sceneLevel(detail, path) : null;
  const holders = useMemo(
    () =>
      !detail || !level
        ? NO_LEVELS
        : crumbsOf(detail, level.path).map((c): Level => {
            const s = sceneOf(detail.shotsInOrder, c.slot)!;
            return { id: c.slot, label: c.label, from: s.start, to: s.start + s.seconds, src: `compositions/${c.slot}.html`, inner: [], holding: true };
          }),
    [detail, level],
  );
  const rest = level ? path.slice(level.path.length) : [];
  const key = rest.join("/");
  const query = useQuery({
    queryKey: ["inside", detail?.name, path.join("/"), version],
    enabled: !!detail && rest.length > 0,
    staleTime: Infinity,
    // The same levels read again (a change to the composition): the last read stays shown meanwhile, not none.
    placeholderData: (last, lastQuery) => (lastQuery?.queryKey[1] === detail?.name && lastQuery?.queryKey[2] === path.join("/") ? last : undefined),
    queryFn: async (): Promise<Level[]> => {
      const d = detail!;
      const scene = level!.scenes.find((s) => s.slot === rest[0]);
      if (!scene) return [];
      // Its host is in the file of the holding scene it's inside, else in index.html.
      const hostFile = level!.holder ? fileUrl(d, `compositions/${level!.holder.slot}.html`) : d.src;
      const src = hostSrc(await read(hostFile).catch(() => ""), scene.slot) ?? `compositions/${scene.slot}.html`;
      const levels: Level[] = [];
      let at: Level = { id: scene.slot, label: scene.copy?.title || scene.slot, from: scene.start, to: scene.start + scene.seconds, src, inner: [] };
      for (let i = 0; ; i++) {
        at.inner = parseInner(await read(fileUrl(d, at.src)).catch(() => ""), at.to - at.from);
        levels.push(at);
        const next = at.inner.find((e) => e.id === rest[i + 1] && e.src);
        if (!next) return levels;
        const from = at.from + next.start;
        at = { id: next.id, label: next.label, from, to: Math.min(at.to, from + next.seconds), src: next.src!, inner: [] };
      }
    },
  });
  const read$ = key ? query.data : undefined;
  return useMemo(() => (read$ ? [...holders, ...read$] : holders), [holders, read$]);
}

const NO_LEVELS: Level[] = [];

/** The levels gone into, after the composition's name in the page's top bar; each goes back up to it. */
export function InsideCrumbs({ levels, onGo }: { levels: Level[]; onGo: (depth: number) => void }) {
  return (
    <>
      {levels.map((l, i) => (
        <span key={l.id} className="flex items-center gap-x-3">
          <CrumbSep />
          {i === levels.length - 1 ? (
            <span className="font-display truncate text-[15px] leading-none text-primary" title="Inside this scene: Esc goes back out">
              {l.label}
            </span>
          ) : (
            <button type="button" onClick={() => onGo(i + 1)} className="truncate text-xs text-muted-foreground transition-colors hover:text-foreground">
              {l.label}
            </button>
          )}
        </span>
      ))}
    </>
  );
}

/**
 * What the innermost level plays, as rows on the composition's axis: a click seeks to an element and picks it to edit
 * in the inspector, a right-click deletes it, and a double-click goes inside one that hosts a sub-composition.
 */
export function InsideRows({ level, fps, seek, onEnter, composition, run, editable }: { level: Level; fps: number; seek: (frame: number) => void; onEnter: (id: string) => void; composition: string; run: Run; editable: boolean }) {
  const a = useAxis();
  const picks = useElementPicks();
  const rows = packRows(level.inner, (e) => ({ from: e.start, to: e.start + e.seconds }));
  if (rows.length === 0)
    return (
      <Row h={30} label={<TrackLabel icon={Layers}>Inside</TrackLabel>}>
        <span className="absolute inset-y-0 flex items-center text-[12px] text-muted-foreground" style={{ left: a.x(Math.round(level.from * fps)) + 6 }}>
          Nothing timed inside {level.label} but its text and effects
        </span>
      </Row>
    );
  return (
    <>
      {rows.map((row, r) => (
        <Row key={r} h={30} label={r === 0 ? <TrackLabel icon={Layers} hint={`What ${level.label} plays: ${level.src}`}>Inside {level.label}</TrackLabel> : null}>
          {row.map((e: Inner) => (
            <InnerBar key={e.id} e={e} level={level} fps={fps} seek={seek} onEnter={onEnter} composition={composition} run={run} editable={editable} />
          ))}
        </Row>
      ))}
    </>
  );
}

/**
 * One timed element of the scene gone into: it takes the playhead to where it starts and picks what it moves,
 * and it is dragged along the axis to put it at another time. The drag writes the element's own tag in the
 * scene's file through the scene's own route, so the change is one of the composition's that Undo takes back,
 * and the cues are not among these rows, having their own.
 */
function InnerBar({
  e,
  level,
  fps,
  seek,
  onEnter,
  composition,
  run,
  editable,
}: {
  e: Inner;
  level: Level;
  fps: number;
  seek: (frame: number) => void;
  onEnter: (id: string) => void;
  composition: string;
  run: Run;
  editable: boolean;
}) {
  const a = useAxis();
  const picks = useElementPicks();
  const { snapFrame, showGuide } = useStudioDnd();
  const from = Math.round((level.from + e.start) * fps);
  const to = Math.round(Math.min(level.to, level.from + e.start + e.seconds) * fps);
  // Where an edge is being dragged to, until the edit comes back and the rows are read again.
  const [live, setLive] = useState<{ from?: number; to?: number } | null>(null);
  const grab = useRef<{ x0: number; mode: "head" | "tail" } | null>(null);

  /** The element's own times, in the scene's seconds, written through the scene's own route. */
  const retime = async (at: { start?: number; duration?: number }) => {
    const file = await api.sceneHtml(composition, level.id).catch(() => null);
    if (!file) return;
    const edit = retimeEdit(file.html, e.id, at);
    if (edit) await run(() => api.editSceneHtml(composition, level.id, [edit]));
  };

  const { setNodeRef, listeners, attributes, transform, isDragging } = useDraggable({
    id: `inner:${level.id}:${e.id}`,
    disabled: !editable,
    data: {
      type: "inner",
      axis: "x",
      snapPx: a.pxPerFrame,
      edges: [from, to],
      onEnd: ({ dx }) => {
        const moved = Math.round(dx / Math.max(0.0001, a.pxPerFrame)) / fps;
        const start = Math.max(0, Math.round((e.start + moved) * 1000) / 1000);
        if (Math.abs(start - e.start) < 1e-6) return;
        void retime({ start });
      },
    } satisfies DragData,
  });

  // An edge dragged by hand, snapped like the studio's other edges, ⌘ to let it go free. The head holds the
  // element's end where it is and moves its start; the tail leaves the start and says how long it plays.
  const handle = (mode: "head" | "tail") =>
    editable && {
      onPointerDown: (ev: React.PointerEvent<HTMLElement>) => {
        ev.stopPropagation();
        ev.currentTarget.setPointerCapture(ev.pointerId);
        grab.current = { x0: ev.clientX, mode };
      },
      onPointerMove: (ev: React.PointerEvent<HTMLElement>) => {
        const g = grab.current;
        if (!g) return;
        const by = (ev.clientX - g.x0) / Math.max(0.0001, a.pxPerFrame);
        if (mode === "head") setLive({ from: Math.max(Math.round(level.from * fps), Math.min(to - 1, snapFrame(from + by, a.pxPerFrame, [from, to], ev.metaKey))) });
        else setLive({ to: Math.max(from + 1, snapFrame(to + by, a.pxPerFrame, [from, to], ev.metaKey)) });
      },
      onPointerUp: (ev: React.PointerEvent<HTMLElement>) => {
        ev.stopPropagation();
        grab.current = null;
        showGuide(null);
        const l = live;
        setLive(null);
        if (!l) return;
        const r = (n: number) => Math.round(n * 1000) / 1000;
        if (mode === "head" && l.from !== undefined && l.from !== from) void retime({ start: r(l.from / fps - level.from), duration: r((to - l.from) / fps) });
        if (mode === "tail" && l.to !== undefined && l.to !== to) void retime({ duration: r((l.to - from) / fps) });
      },
      onClick: (ev: React.MouseEvent) => ev.stopPropagation(),
    };

  const f0 = live?.from ?? from;
  const f1 = live?.to ?? to;
  const left = a.x(f0);
  const target = `#${CSS.escape(e.id)}`;
  const picked = !!picks && picks.pickedId === e.id;
  const items = [
    ...(picks ? [{ id: "pick", label: `Edit #${e.id}`, icon: SquareMousePointer, run: () => picks.pick(level.id, target) }] : []),
    ...(picks?.removeAt ? [{ id: "delete", label: `Delete #${e.id}`, icon: Trash2, keys: keysOf("delete"), danger: true, apart: true, run: () => picks.removeAt!(level.id, target) }] : []),
  ];
  return (
    <ItemMenu items={items}>
      <button
        ref={setNodeRef}
        type="button"
        {...listeners}
        {...attributes}
        onClick={() => {
          seek(from);
          picks?.pick(level.id, target);
        }}
        onDoubleClick={e.src ? () => onEnter(e.id) : undefined}
        title={`${e.label} · ${e.start}s for ${+e.seconds.toFixed(3)}s`}
        className={cn(
          "group absolute top-1 bottom-1 flex items-center gap-1 overflow-hidden rounded-[5px] border px-1.5 text-left text-[12px]",
          e.src ? "border-primary/50 bg-primary/15 text-foreground hover:bg-primary/25" : "border-border bg-card/80 text-muted-foreground hover:text-foreground",
          picked && "ring-1 ring-primary text-foreground",
          // It is a button that seeks before it is a thing to drag, so it keeps the pointer until one is under way.
          isDragging ? "z-20 cursor-grabbing opacity-80" : "cursor-pointer",
        )}
        style={{ left, width: Math.max(14, a.x(f1) - left - 2), transform: transform ? `translateX(${transform.x}px)` : undefined }}
      >
        {e.src && <CornerDownRight className="size-3 shrink-0 text-primary" />}
        <span className="truncate">{e.label}</span>
        <span className="legend ml-auto shrink-0 opacity-60">{e.tag}</span>
        {editable && (
          <>
            <span {...handle("head")} aria-hidden className="absolute inset-y-0 left-0 w-1.5 cursor-ew-resize rounded-l-[5px] opacity-0 group-hover:opacity-100 hover:bg-primary/70" />
            <span {...handle("tail")} aria-hidden className="absolute inset-y-0 right-0 w-1.5 cursor-ew-resize rounded-r-[5px] opacity-0 group-hover:opacity-100 hover:bg-primary/70" />
          </>
        )}
      </button>
    </ItemMenu>
  );
}
