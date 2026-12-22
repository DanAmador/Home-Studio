import { Crosshair, Locate, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { timecode } from "@/lib/format";
import { cn } from "@/lib/utils";
import { NumField, Seg } from "@/components/recipe-editor/controls";
import type { DataEvent, EventKind } from "@/components/recipe-editor/hints";
import { eventName, KIND_META, KINDS, pinSummary, repin, type Mark, type MarkKind, type Span } from "./model";
import type { MarksApi } from "./useShotMarks";

export function KindGlyph({ kind, className }: { kind: MarkKind; className?: string }) {
  const { icon: Icon, color } = KIND_META[kind];
  return <Icon className={cn("size-3.5 shrink-0", className)} style={{ color }} />;
}

/** The picked mark: its kind, what it is pinned to, and what is particular to its kind. Without one, a way to make one. */
export function MarkInspector({
  marks,
  spans,
  events,
  eventKinds,
  frames,
  fps,
  frame,
  seek,
  regions,
}: {
  marks: MarksApi;
  spans: Map<string, Span>;
  events: DataEvent[];
  eventKinds: Record<string, EventKind>;
  frames: number;
  fps: number;
  frame: number;
  seek: (f: number) => void;
  /** The regions the shot's data track records, by name: what a mark can be on. */
  regions: string[];
}) {
  const selected = marks.marks.find((m) => m.id === marks.selectedId);
  if (!selected) {
    return (
      <div className="space-y-2 px-3 py-3">
        <p className="text-xs text-muted-foreground">No mark picked. Drag on the Marks lane to place one, click an event to pin one to it, or pick one to edit it.</p>
        <div className="flex flex-wrap gap-1.5">
          {KINDS.map((k) => (
            <Button key={k} size="xs" variant="outline" onClick={() => marks.add(k, { type: "frame", frame })} className="gap-1.5">
              <KindGlyph kind={k} className="size-3" /> {KIND_META[k].label} at f{frame}
            </Button>
          ))}
        </div>
      </div>
    );
  }
  const s = spans.get(selected.id)!;
  const set = (patch: Partial<Mark>) => marks.update(selected.id, patch);
  const pin = selected.pin;
  const last = frames - 1;
  return (
    <div className="space-y-3 px-3 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="tc text-[10px] text-muted-foreground">
          {pinSummary(pin, events, eventKinds)} · {timecode(s.from, fps)}
          {s.to > s.from ? ` → ${timecode(s.to, fps)}` : ""}
        </span>
        <div className="ml-auto flex gap-1">
          <Button size="xs" variant="outline" onClick={() => seek(s.from)} className="gap-1">
            <Locate /> Go
          </Button>
          <Button size="xs" variant="destructive" onClick={() => marks.remove(selected.id)} className="gap-1">
            <Trash2 /> Delete
          </Button>
        </div>
      </div>
      <Seg value={selected.kind} onChange={(kind) => set({ kind })} options={KINDS.map((k) => ({ value: k, label: <><KindGlyph kind={k} className="size-3" />{KIND_META[k].label}</> }))} />
      <div className="space-y-1.5">
        <p className="legend">Pinned to</p>
        <Seg
          value={pin.type}
          onChange={(t) => set({ pin: repin(selected, t, s, frame, events, frames) })}
          options={[
            { value: "frame", label: "A frame", title: "Stays with this shot" },
            { value: "range", label: "A range", title: "Stays with this shot" },
            { value: "event", label: "An event", title: "Kept with the shot's case: every shot of the case shows it, a newer one too", disabled: events.length === 0 },
          ]}
        />
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          {pin.type === "frame" && <NumField label="frame" value={pin.frame} max={last} onChange={(f) => set({ pin: { type: "frame", frame: f } })} />}
          {pin.type === "range" && (
            <>
              <NumField label="from" value={pin.from} max={last} onChange={(from) => set({ pin: { ...pin, from } })} />
              <NumField label="to" value={pin.to} max={last} onChange={(to) => set({ pin: { ...pin, to } })} />
            </>
          )}
          {pin.type === "event" && (
            <>
              <Select value={pin.event} onValueChange={(event) => set({ pin: { ...pin, event } })}>
                <SelectTrigger size="sm" className="tc h-7 min-w-40 text-[11px]">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {events.map((e) => (
                    <SelectItem key={e.id} value={e.id} className="tc text-xs">
                      {eventName(e, eventKinds)} · f{e.frame}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <NumField label="before" value={pin.before} onChange={(before) => set({ pin: { ...pin, before } })} />
              <NumField label="after" value={pin.after} onChange={(after) => set({ pin: { ...pin, after } })} />
            </>
          )}
        </div>
      </div>
      <MarkFields key={selected.id} mark={selected} onChange={set} aim={marks.aim} onAim={marks.setAim} regions={regions} />
    </div>
  );
}

const PLACEHOLDER: Record<MarkKind, string> = {
  zoom: "Why zoom here (optional)",
  highlight: "Label for the region (optional)",
  caption: "What the caption says",
  note: "What to remember about this moment",
};

const WHOLE = { x: 0, y: 0, w: 1, h: 1 };
const isWhole = (b: Mark["crop"]) => b.x === 0 && b.y === 0 && b.w === 1 && b.h === 1;
const pct = (n: number) => Math.round(n * 100);
const PICTURE = "__picture";

/**
 * What a mark is on and how it reads, as a HyperFrames cue (issue #39): its words; its target, a region
 * the shot records (the zoom follows it) or the picture; the box on it, drawn on the picture; a zoom's
 * room round its box; and where the words sit.
 */
function MarkFields({ mark, onChange, aim, onAim, regions }: { mark: Mark; onChange: (patch: Partial<Mark>) => void; aim: boolean; onAim: (aim: boolean) => void; regions: string[] }) {
  // Enter or Esc hands the keys back to the timeline.
  const blur = (e: React.KeyboardEvent<HTMLElement>) => {
    if ((e.key === "Enter" && !e.shiftKey) || e.key === "Escape") {
      e.preventDefault();
      e.currentTarget.blur();
    }
  };
  const on = mark.target && !regions.includes(mark.target) ? [...regions, mark.target] : regions;
  const box = mark.target
    ? isWhole(mark.crop)
      ? `all of ${mark.target}`
      : `part of ${mark.target}`
    : `box ${pct(mark.crop.x)},${pct(mark.crop.y)} · ${pct(mark.crop.w)}×${pct(mark.crop.h)}%`;
  const place = typeof mark.textAt === "object" ? "spot" : mark.textAt;
  return (
    <div className="space-y-2.5">
      {mark.kind === "note" ? (
        <Textarea value={mark.text} placeholder={PLACEHOLDER.note} onChange={(e) => onChange({ text: e.target.value })} onKeyDown={blur} className="min-h-14 text-xs md:text-xs" />
      ) : (
        <Input value={mark.text} placeholder={PLACEHOLDER[mark.kind]} onChange={(e) => onChange({ text: e.target.value })} onKeyDown={blur} className="h-7 text-xs md:text-xs" />
      )}
      {mark.kind !== "note" && (
        <>
          <div className="space-y-1.5">
            <p className="legend">On</p>
            <div className="flex flex-wrap items-center gap-2">
              <Select
                value={mark.target ?? PICTURE}
                onValueChange={(v) => onChange(v === PICTURE ? { target: null, crop: { x: 0.35, y: 0.3, w: 0.3, h: 0.4 } } : { target: v, crop: WHOLE })}
              >
                <SelectTrigger size="sm" className="tc h-7 min-w-36 text-[11px]">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={PICTURE} className="text-xs">
                    The picture (stays put)
                  </SelectItem>
                  {on.map((r) => (
                    <SelectItem key={r} value={r} className="tc text-xs">
                      {r} (followed)
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {regions.length === 0 && !mark.target && <span className="text-[10px] text-muted-foreground">This shot records no regions to follow.</span>}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="tc text-[10px] text-muted-foreground">{box}</span>
              <Button type="button" size="xs" variant={aim ? "default" : "outline"} aria-pressed={aim} onClick={() => onAim(!aim)} className="ml-auto gap-1">
                <Crosshair /> {aim ? "Drawing… (Esc)" : "Draw its box"}
              </Button>
              {mark.target && !isWhole(mark.crop) && (
                <Button type="button" size="xs" variant="ghost" onClick={() => onChange({ crop: WHOLE })}>
                  All of it
                </Button>
              )}
            </div>
          </div>
          {mark.kind === "zoom" && (
            <div className="flex items-center gap-3">
              <span className="legend">room</span>
              <input type="range" min={0} max={1} step={0.05} value={mark.pad} onChange={(e) => onChange({ pad: Number(e.target.value) })} className="h-1 min-w-0 flex-1 accent-[var(--chart-2)]" aria-label="Room round the box" />
              <span className="tc w-9 text-right text-xs">{pct(mark.pad)}%</span>
            </div>
          )}
          <div className="space-y-1.5">
            <p className="legend">Words</p>
            <Seg
              value={place}
              onChange={(p) => onChange({ textAt: p === "spot" ? { x: 0.5, y: 0.8 } : p })}
              options={[
                { value: "above", label: "Above", title: "Just above its box, moving with it" },
                { value: "below", label: "Below", title: "Just below its box, moving with it" },
                { value: "top", label: "Top" },
                { value: "middle", label: "Middle" },
                { value: "bottom", label: "Bottom" },
                { value: "spot", label: "Spot", title: "Wherever you drag them on the picture" },
              ]}
            />
          </div>
        </>
      )}
    </div>
  );
}
