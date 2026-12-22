import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import type { Box } from "@homestudio/contract/api";
import { boxAt, boxOnFrame, cameraAt, FULL, textPlace, type Tracks, type View } from "./camera";
import { isActive, KIND_META, type Mark, type Span } from "./model";

/**
 * The marks that apply at the playhead, on the clip as HyperFrames will render them (issue #39): the
 * zoom moves the camera, highlights and words sit where the camera shows their boxes. The picked mark
 * shows its box, and while aiming its box is drawn on the picture, which the camera then shows whole.
 */

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

function useBoxSize(ref: RefObject<HTMLElement | null>): { w: number; h: number } {
  const [size, setSize] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    const observer = new ResizeObserver(read);
    observer.observe(el);
    read();
    return () => observer.disconnect();
  }, [ref]);
  return size;
}

interface Input {
  videoRef: RefObject<HTMLVideoElement | null>;
  /** width / height of the clip's picture. */
  aspect: number;
  frame: number;
  marks: Mark[];
  spans: Map<string, Span>;
  /** The regions the shot's data track records, smoothed, for marks that follow one. */
  tracks: Tracks;
  selectedId: string | null;
  aim: boolean;
  onChange: (id: string, patch: Partial<Mark>) => void;
}

/** What to hand the player: a style for the video (the camera) and the overlay (everything else). */
export function usePictureView({ videoRef, aspect, frame, marks, spans, tracks, selectedId, aim, onChange }: Input): { videoStyle: CSSProperties | undefined; overlay: ReactNode } {
  const { w, h } = useBoxSize(videoRef);
  // The picture sits inside the video's box, letterboxed (object-fit: contain).
  let pw = w;
  let ph = w / aspect;
  if (ph > h) {
    ph = h;
    pw = h * aspect;
  }
  const left = (w - pw) / 2;
  const top = (h - ph) / 2;

  const selected = marks.find((m) => m.id === selectedId) ?? null;
  const aiming = aim && selected && selected.kind !== "note" ? selected : null;
  // While a box is drawn the camera shows the whole picture, so what's drawn is where it lands.
  const view: View = aiming ? FULL : cameraAt(marks, spans, frame, tracks);
  const zoomed = view.w < 1;
  // Scaling by 1/w about the point that stays put puts the view's top-left at the frame's.
  const fixed = (at: number, size: number) => (size < 1 ? at / (1 - size) : 0.5);
  const videoStyle: CSSProperties | undefined = w
    ? { transform: zoomed ? `scale(${1 / view.w})` : "none", transformOrigin: `${left + fixed(view.x, view.w) * pw}px ${top + fixed(view.y, view.h) * ph}px` }
    : undefined;

  const active = marks.filter((m) => isActive(spans.get(m.id), frame));
  const placed = (m: Mark) => {
    const box = boxAt(m, frame, tracks);
    return box && boxOnFrame(box, view);
  };
  const highlights = active.filter((m) => m.kind === "highlight" && m.id !== aiming?.id);
  const worded = active.filter((m) => (m.kind === "caption" || m.kind === "zoom") && m.text.trim() && m.id !== aiming?.id);
  const notes = active.filter((m) => m.kind === "note" && m.text.trim());
  const zoom = active.find((m) => m.kind === "zoom");
  const selectedBox = selected && selected.kind !== "note" ? placed(selected) : null;

  const overlay = w ? (
    <div className="pointer-events-none absolute inset-0 overflow-hidden">
      <div className="absolute" style={{ left, top, width: pw, height: ph }}>
        {highlights.map((m) => {
          const box = placed(m);
          return box ? <Region key={m.id} box={box} color={KIND_META.highlight.color} label={m.text} /> : null;
        })}
        {selected && selectedBox && !highlights.includes(selected) && <Region box={selectedBox} color={KIND_META[selected.kind].color} label="" dashed />}

        {worded.map((m) => {
          const at = textPlace(m.textAt, placed(m));
          return <Words key={m.id} x={at.x} y={at.y} hang={at.hang} text={m.text} quiet={m.kind === "zoom"} />;
        })}

        <div className="absolute left-3 top-3 flex flex-col items-start gap-1.5">
          {notes.map((m) => (
            <span key={m.id} className="flex max-w-[22rem] items-start gap-1.5 rounded-md border bg-card/90 px-2 py-1 text-xs shadow" style={{ borderColor: KIND_META.note.color }}>
              <KIND_META.note.icon className="mt-px size-3 shrink-0" style={{ color: KIND_META.note.color }} />
              {m.text}
            </span>
          ))}
        </div>
        <div className="absolute right-3 top-3 flex flex-col items-end gap-1.5">
          {zoom && !aiming && (
            <span className="tc rounded-md bg-black/65 px-2 py-1 text-[11px]" style={{ color: KIND_META.zoom.color }}>
              ZOOM{zoom.target ? ` · ${zoom.target}` : ""}
            </span>
          )}
          {aiming && (
            <span className="tc rounded-md bg-primary px-2 py-1 text-[11px] text-primary-foreground">
              drag its box{aiming.target ? ` on ${aiming.target}` : ""} · Esc when done
            </span>
          )}
        </div>

        {aiming && <Aim mark={aiming} target={aiming.target ? boxAt({ target: aiming.target, crop: { x: 0, y: 0, w: 1, h: 1 } }, frame, tracks) : null} onChange={onChange} />}
        {selected && typeof selected.textAt === "object" && !aiming && <SpotHandle mark={selected} onChange={onChange} />}
      </div>
    </div>
  ) : null;

  return { videoStyle, overlay };
}

function Region({ box, color, label, dashed }: { box: Box; color: string; label: string; dashed?: boolean }) {
  return (
    <div
      className="absolute rounded-[3px]"
      style={{
        left: `${box.x * 100}%`,
        top: `${box.y * 100}%`,
        width: `${box.w * 100}%`,
        height: `${box.h * 100}%`,
        outline: `2px ${dashed ? "dashed" : "solid"} ${color}`,
        outlineOffset: 2,
        background: dashed ? undefined : `color-mix(in oklch, ${color} 12%, transparent)`,
        boxShadow: dashed ? undefined : `0 0 0 1px rgb(0 0 0 / 0.5), 0 0 24px color-mix(in oklch, ${color} 45%, transparent)`,
      }}
    >
      {label.trim() && (
        <span className="absolute -top-6 left-0 whitespace-nowrap rounded-sm px-1.5 py-0.5 text-[11px] font-medium text-black" style={{ background: color }}>
          {label}
        </span>
      )}
    </div>
  );
}

/** A mark's words, hanging below a point, sitting above it, or centred on it. A zoom's reason is smaller than a caption. */
function Words({ x, y, hang, text, quiet }: { x: number; y: number; hang: "above" | "below" | "centre"; text: string; quiet?: boolean }) {
  const shift = hang === "above" ? "-100%" : hang === "below" ? "0%" : "-50%";
  return (
    <p className="absolute max-w-[80%] text-center" style={{ left: `${clamp(x, 0, 1) * 100}%`, top: `${clamp(y, 0, 1) * 100}%`, transform: `translate(-50%, ${shift})`, padding: hang === "centre" ? 0 : "6px 0" }}>
      <span className={`inline-block rounded-md bg-black/65 px-3.5 py-1.5 font-display leading-tight text-white ${quiet ? "text-[clamp(12px,1.4vw,18px)]" : "text-[clamp(16px,2.4vw,30px)]"}`}>{text}</span>
    </p>
  );
}

/** Takes the pointer over the picture to drag a mark's box: on its target, a share of the target's box; otherwise of the picture. */
function Aim({ mark, target, onChange }: { mark: Mark; target: Box | null; onChange: (id: string, patch: Partial<Mark>) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const start = useRef<{ x: number; y: number } | null>(null);
  const at = (e: React.PointerEvent) => {
    const r = ref.current!.getBoundingClientRect();
    return { x: clamp((e.clientX - r.left) / r.width, 0, 1), y: clamp((e.clientY - r.top) / r.height, 0, 1) };
  };
  const apply = (e: React.PointerEvent) => {
    const p = at(e);
    const s = start.current!;
    const drawn = { x: Math.min(s.x, p.x), y: Math.min(s.y, p.y), w: Math.max(0.01, Math.abs(p.x - s.x)), h: Math.max(0.01, Math.abs(p.y - s.y)) };
    const on = target ?? { x: 0, y: 0, w: 1, h: 1 };
    const crop = {
      x: clamp((drawn.x - on.x) / on.w, 0, 0.99),
      y: clamp((drawn.y - on.y) / on.h, 0, 0.99),
      w: clamp(drawn.w / on.w, 0.01, 1),
      h: clamp(drawn.h / on.h, 0.01, 1),
    };
    onChange(mark.id, { crop: { ...crop, w: Math.min(crop.w, 1 - crop.x), h: Math.min(crop.h, 1 - crop.y) } });
  };
  return (
    <>
      {target && <Region box={target} color="var(--muted-foreground)" label={mark.target ?? ""} dashed />}
      <div
        ref={ref}
        className="pointer-events-auto absolute inset-0 cursor-crosshair touch-none"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          start.current = at(e);
        }}
        onPointerMove={(e) => start.current && apply(e)}
        onPointerUp={(e) => {
          if (start.current) apply(e);
          start.current = null;
        }}
        onPointerCancel={() => (start.current = null)}
      />
    </>
  );
}

/** The picked mark's words, when they sit on a spot: a handle to drag them by. */
function SpotHandle({ mark, onChange }: { mark: Mark; onChange: (id: string, patch: Partial<Mark>) => void }) {
  const spot = mark.textAt as { x: number; y: number };
  const drag = (e: React.PointerEvent<HTMLButtonElement>) => {
    const r = e.currentTarget.parentElement!.getBoundingClientRect();
    onChange(mark.id, { textAt: { x: clamp((e.clientX - r.left) / r.width, 0, 1), y: clamp((e.clientY - r.top) / r.height, 0, 1) } });
  };
  return (
    <button
      type="button"
      aria-label="Drag the words"
      title="Drag the words"
      className="pointer-events-auto absolute size-4 -translate-x-1/2 -translate-y-1/2 cursor-move rounded-full border-2 border-white bg-primary shadow touch-none"
      style={{ left: `${spot.x * 100}%`, top: `${spot.y * 100}%` }}
      onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
      onPointerMove={(e) => e.currentTarget.hasPointerCapture(e.pointerId) && drag(e)}
    />
  );
}
