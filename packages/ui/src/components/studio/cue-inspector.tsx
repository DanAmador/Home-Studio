import { useEffect, useMemo, useState, type ReactNode } from "react";
import { AlignVerticalJustifyCenter, Copy, Plus, Trash2, X } from "lucide-react";
import type { CompositionVariable, CueElement, CueElementEdit } from "@homestudio/contract/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { regionWords } from "./camera";
import { EASES, kindLook, kindProps } from "./kinds";
import { Panel } from "./shell";

/**
 * Any cue, whatever runtime plays it: HomeStudio's zoom and caption, or a brought-in project's ring and stat.
 * Its words first, then what it starts and ends with (the anchor panel, drawn in the place left below the
 * words), its timing, its look (the properties a name in words is known for), and the rest of its own
 * `data-*` attributes folded under Advanced. Each property gets the control its name and value call for
 * (regions as chips, a box as four shares, the words' place as a grid, numbers as a slider), and anything
 * else a plain field, so nothing a cue says is out of reach. Every change is saved as it's made; the
 * player reloads with it.
 */

export type CueEdit = Omit<CueElementEdit, "slot" | "id">;

const r3 = (n: number) => Math.round(n * 1000) / 1000;
const NUMBER = /^-?\d+(\.\d+)?$/;
/** The ones a reader looks for first, in this order; the rest follow by name. */
const FIRST = ["target", "label", "crop", "text-at", "place", "pad"];
/** Kept off the list: what HomeStudio writes for itself (a cue trimmed out of its scene, and from where: HomeStudio#102). */
const HIDDEN = new Set(["mark", "hidden", "trimmed-from", "var-text"]);
/** What the words "Look" holds: the properties that have a name in words (WORDS); the rest are Advanced, by their `data-*` name. */
const isLook = (name: string) => name in WORDS;

export function CueInspector({
  element,
  sceneLabel,
  sceneStart,
  start,
  seconds,
  earliest,
  playhead,
  regions,
  known,
  variables,
  format,
  onEdit,
  onCopy,
  onRemove,
  busy,
  anchor,
  translations,
}: {
  element: CueElement;
  sceneLabel: string;
  /** Where its scene starts in the composition, in seconds: its timing is the scene's. */
  sceneStart: number;
  /** When it starts and how long it lasts, whole: a text over cuts is a piece in each scene, and `element` one of them. */
  start: number;
  seconds: number;
  /** How far before its scene it can start: into the scenes before it, or not at all. */
  earliest: number;
  /** The playhead, in seconds of the composition. */
  playhead: number;
  /** The regions its shot's data track records: what it can be on. */
  regions: string[];
  /** Every cue element in the composition: the values and properties others of its kind use, to suggest. */
  known: CueElement[];
  /** Its scene's variables: what its words can show (`data-var-text`). */
  variables: CompositionVariable[];
  /**
   * The format on the monitor when it isn't the composition's own: a property may have its own value there
   * (its box and its words' place, `data-crop-9x16` / `data-text-at-9x16`). Its words are the same in every
   * format, so the Words section has no own toggle: a cue's text per format is out of scope (#189); another
   * language's words are `data-text-<lang>` (ADR 0008).
   */
  format: { id: string; label: string } | null;
  onEdit: (edit: CueEdit) => void;
  onCopy: (start: number) => void;
  onRemove: () => void;
  /** What holds its start and end to a word or a moment (AnchorPanel), shown under its words. */
  anchor?: ReactNode;
  /** The caption's words in each language (CueTranslations), under its words. */
  translations?: ReactNode;
  busy: boolean;
}) {
  const look = kindLook(element.kind);
  const Icon = look.icon;
  const local = r3(Math.max(earliest, playhead - sceneStart));
  const same = useMemo(() => known.filter((k) => k.kind === element.kind), [known, element.kind]);
  const suffix = format ? `-${format.id}` : null;

  // Base properties, each with its format's own value beside it (`crop` and `crop-9x16`).
  const names = Object.keys(element.props).filter((p) => !HIDDEN.has(p) && !/-\d+x\d+$/.test(p));
  const ordered = [...FIRST.filter((p) => names.includes(p)), ...names.filter((p) => !FIRST.includes(p)).sort()];
  const own = kindProps(element.kind);
  const offered = [...new Set([...Object.keys(own), ...same.flatMap((k) => Object.keys(k.props))])].filter((p) => !HIDDEN.has(p) && !/-\d+x\d+$/.test(p) && !(p in element.props)).sort();
  const hasKicker = element.words.some((w) => w.part === "kicker");
  const lookProps = ordered.filter(isLook);
  const advanced = ordered.filter((p) => !isLook(p));
  const row = (name: string, raw: boolean) => {
    const own = suffix ? element.props[`${name}${suffix}`] : undefined;
    const editing = own !== undefined ? `${name}${suffix}` : name;
    return (
      <PropRow
        key={`${element.id}:${name}`}
        name={name}
        raw={raw}
        value={element.props[editing] ?? ""}
        shared={own !== undefined ? element.props[name] : undefined}
        regions={regions}
        join={element.native ? "+" : undefined}
        seen={[...new Set(same.map((k) => k.props[name]).filter((v): v is string => v !== undefined))]}
        onCommit={(value) => onEdit({ props: { [editing]: value } })}
        onRemove={() => onEdit({ props: { [name]: null, ...(suffix ? { [`${name}${suffix}`]: null } : {}) } })}
        ownToggle={
          format && (
            <button
              type="button"
              onClick={() => onEdit({ props: { [`${name}${suffix}`]: own !== undefined ? null : (element.props[name] ?? "") } })}
              className={cn("tc rounded border px-1 text-[12px] transition-colors", own !== undefined ? "border-primary/70 bg-primary/15 text-primary" : "border-transparent text-muted-foreground hover:border-border hover:text-foreground")}
              title={own !== undefined ? `${format.label} has its own value: reset it` : `Give ${format.label} a value of its own`}
            >
              {own !== undefined ? "●" : "○"} {format.label}
            </button>
          )
        }
      />
    );
  };
  const formatNote = format && (
    <span className="tc text-[12px] text-muted-foreground" title={`A property can have its own value in ${format.label}`}>
      ● = own in {format.label}
    </span>
  );

  return (
    <div className="pb-6">
      <div className="flex items-center gap-2 border-b px-3.5 py-3">
        <span className="grid size-7 shrink-0 place-items-center rounded-md text-black/80" style={{ background: look.color }}>
          <Icon className="size-4" />
        </span>
        <div className="min-w-0">
          <p className="text-[13px] font-medium leading-tight">{look.label}</p>
          <p className="tc truncate text-[12px] text-muted-foreground" title={element.id}>
            {sceneLabel} · {element.id}
          </p>
        </div>
        <div className="ml-auto flex items-center gap-0.5">
          <Button size="icon-sm" variant="ghost" disabled={busy} onClick={() => onCopy(local)} aria-label="Duplicate at the playhead" title="Duplicate at the playhead (⌘D)">
            <Copy />
          </Button>
          <Button size="icon-sm" variant="ghost" disabled={busy} onClick={onRemove} className="hover:text-destructive" aria-label="Delete the cue" title="Delete (⌫)">
            <Trash2 />
          </Button>
        </div>
      </div>

      {(element.words.some((w) => w.part !== null || w.text !== "" || element.kind === "caption") || variables.length > 0) && (
        <Panel
          title="Words"
          action={
            variables.length > 0 && (
              <BindVariable variables={variables} value={element.props["var-text"] ?? null} onChange={(id) => onEdit({ props: { "var-text": id } })} />
            )
          }
        >
          {element.props["var-text"] && (
            <p className="text-[12px] leading-snug text-primary">
              Shows its scene's {variables.find((v) => v.id === element.props["var-text"])?.label ?? element.props["var-text"]}; the words below play only where it has none.
            </p>
          )}
          {element.words.map((w) => (
            <WordsField key={`${element.id}:${w.part ?? ""}`} label={w.part ? partLabel(w.part) : null} value={w.text} onCommit={(text) => onEdit({ words: [{ part: w.part, text }] })} />
          ))}
          {element.native && element.kind !== "cursor" && !hasKicker && (
            <Button size="xs" variant="outline" onClick={() => onEdit({ words: [{ part: "kicker", text: "New" }] })} title="A short line in small letters above the words">
              <Plus /> Small line above
            </Button>
          )}
        </Panel>
      )}

      {translations}

      {/* What it starts and ends with, below its words. */}
      {anchor}

      <Panel title="Timing" action={<span className="tc text-[12px] text-muted-foreground">in {sceneLabel}</span>}>
        <div className="grid grid-cols-2 gap-2">
          <NumberBox label="Starts" unit="s" value={start} step={0.1} min={earliest} onCommit={(start) => onEdit({ start })} />
          <NumberBox label="Lasts" unit="s" value={seconds} step={0.1} min={0.05} onCommit={(duration) => onEdit({ duration })} />
        </div>
        <div className="flex flex-wrap gap-1.5">
          <Button size="xs" variant="outline" onClick={() => onEdit({ start: local })} title="Start it where the playhead is">
            Start at playhead
          </Button>
          <Button size="xs" variant="outline" disabled={local <= start} onClick={() => onEdit({ duration: r3(local - start) })} title="End it where the playhead is">
            End at playhead
          </Button>
        </div>
      </Panel>

      {lookProps.length > 0 && (
        <Panel title="Look" action={formatNote}>
          {lookProps.map((name) => row(name, false))}
        </Panel>
      )}

      <Panel title="Advanced" fold={{ summary: advanced.length ? `${advanced.length} more ${advanced.length === 1 ? "property" : "properties"}` : "add a property", defaultOpen: !element.native }}>
        {lookProps.length === 0 && formatNote}
        {ordered.length === 0 && <p className="text-muted-foreground">It has no properties of its own.</p>}
        {advanced.map((name) => row(name, true))}
        <AddProp offered={offered} onAdd={(name) => onEdit({ props: { [name]: own[name] ?? same.find((k) => k.props[name] !== undefined)?.props[name] ?? "" } })} />
      </Panel>
    </div>
  );
}

/** A caption's parts in words: its kicker the small line above, its title the main line, its sub the small line below. */
const PARTS: Record<string, string> = { kicker: "Small line above", title: "Main line", sub: "Small line below" };
const partLabel = (part: string) => {
  const name = part.replace(/^[a-z]+-/, "");
  return PARTS[name] ?? name.charAt(0).toUpperCase() + name.slice(1).replace(/-/g, " ");
};

/** Text saved when it's left (or ⌘⏎), never on every keystroke. */
function WordsField({ label, value, onCommit }: { label: string | null; value: string; onCommit: (v: string) => void }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const commit = () => draft !== value && onCommit(draft);
  return (
    <label className="block space-y-1">
      {label && <span className="legend">{label}</span>}
      <Textarea
        value={draft}
        rows={Math.min(4, Math.max(1, Math.ceil(draft.length / 34)))}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          // Enter saves, as a caption is a line; ⇧Enter breaks it.
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            (e.currentTarget as HTMLTextAreaElement).blur();
          }
          if (e.key === "Escape") setDraft(value);
        }}
        placeholder="The words shown"
        className="min-h-8 resize-none text-[13px] leading-snug md:text-[13px]"
      />
    </label>
  );
}

/** A number, saved when it's left or Enter is pressed; dragging its label scrubs it. */
export function NumberBox({ label, unit, value, step, min, max, onCommit }: { label: string; unit?: string; value: number; step: number; min?: number; max?: number; onCommit: (v: number) => void }) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  const clamp = (n: number) => Math.min(max ?? Infinity, Math.max(min ?? -Infinity, n));
  const commit = (text = draft) => {
    const n = Number(text);
    if (Number.isFinite(n) && n !== value) onCommit(r3(clamp(n)));
    else setDraft(String(value));
  };
  const scrub = (e: React.PointerEvent<HTMLSpanElement>) => {
    const x0 = e.clientX;
    const v0 = Number(draft) || 0;
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    let last = v0;
    const move = (m: PointerEvent) => {
      last = r3(clamp(v0 + Math.round((m.clientX - x0) / 4) * step));
      setDraft(String(last));
    };
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      if (last !== value) onCommit(last);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
  };
  return (
    <label className="block space-y-1">
      <span onPointerDown={scrub} className="legend cursor-ew-resize select-none" title="Drag to scrub">
        {label}
      </span>
      <div className="relative">
        <Input
          type="number"
          step={step}
          min={min}
          max={max}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => commit()}
          onKeyDown={(e) => e.key === "Enter" && commit()}
          className="tc h-8 pr-6 text-xs md:text-xs"
        />
        {unit && <span className="tc pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[12px] text-muted-foreground">{unit}</span>}
      </div>
    </label>
  );
}

/** One property, by the control its name and value call for. */
function PropRow({ name, raw, value, shared, regions, join, seen, onCommit, onRemove, ownToggle }: { name: string; raw: boolean; value: string; shared?: string; regions: string[]; join?: "+"; seen: string[]; onCommit: (v: string) => void; onRemove: () => void; ownToggle?: ReactNode }) {
  let control: ReactNode;
  if (name === "target") control = <TargetField value={value} regions={regions} join={join} onCommit={onCommit} />;
  else if (name === "crop") control = <BoxField value={value} onCommit={onCommit} />;
  else if (name === "text-at") control = <PlaceField value={value} onCommit={onCommit} />;
  else if (name === "ease" && !NUMBER.test(value)) control = <EaseField value={value} onCommit={onCommit} />;
  else if (value === "true" || value === "false") control = <Switch size="sm" checked={value === "true"} onCheckedChange={(c) => onCommit(String(c))} aria-label={name} />;
  else if (NUMBER.test(value)) control = <SliderField name={name} value={Number(value)} onCommit={(n) => onCommit(String(n))} />;
  else if (seen.length > 1 && seen.every((s) => s.length <= 12 && !s.includes(" "))) control = <ChoiceField value={value} options={seen} onCommit={onCommit} />;
  else control = <TextField value={value} onCommit={onCommit} />;
  return (
    <div className="group/prop space-y-1 py-0.5">
      <div className="flex items-center gap-1.5">
        <span className="text-[12px] text-foreground/90" title={raw ? undefined : `data-${name}`}>
          {words(name)}
        </span>
        {raw && <span className="tc text-[12px] text-muted-foreground">data-{name}</span>}
        <span className="ml-auto flex items-center gap-1">
          {ownToggle}
          <button type="button" onClick={onRemove} className="grid size-4 place-items-center rounded text-muted-foreground/0 transition-colors hover:text-destructive group-hover/prop:text-muted-foreground" aria-label={`Take ${name} away`} title="Take it away">
            <X className="size-3" />
          </button>
        </span>
      </div>
      {control}
      {shared !== undefined && <p className="tc text-[12px] text-muted-foreground">shared: {shared || "none"}</p>}
    </div>
  );
}

const WORDS: Record<string, string> = { "text-at": "Words sit", pad: "Room round it", target: "On", crop: "Box", place: "Place", label: "Label", "bias-x": "Lean across", "bias-y": "Lean down", ease: "Ease", hold: "Holds its first box", size: "Size", ripple: "Ripple frames" };
const words = (name: string) => WORDS[name] ?? name.charAt(0).toUpperCase() + name.slice(1).replace(/-/g, " ");

function TextField({ value, onCommit }: { value: string; onCommit: (v: string) => void }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  return <Input value={draft} onChange={(e) => setDraft(e.target.value)} onBlur={() => draft !== value && onCommit(draft)} onKeyDown={(e) => e.key === "Enter" && (e.currentTarget as HTMLInputElement).blur()} className="h-8 text-xs md:text-xs" />;
}

/** A number as a slider over the range it plausibly lives in, with the number itself to type. */
function SliderField({ name, value, onCommit }: { name: string; value: number; onCommit: (v: number) => void }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  // Shares and leans live in small ranges; a bigger number is pixels (a ring's pad of 24).
  const range = name.startsWith("bias") ? { min: -1, max: 1, step: 0.01 } : name === "ease" ? { min: 0, max: 1, step: 0.05 } : value > 4 ? { min: 0, max: Math.max(64, Math.ceil(value * 2)), step: 1 } : { min: 0, max: 4, step: 0.05 };
  return (
    <div className="flex items-center gap-2">
      <input
        type="range"
        min={range.min}
        max={range.max}
        step={range.step}
        value={draft}
        onChange={(e) => setDraft(Number(e.target.value))}
        onPointerUp={() => draft !== value && onCommit(r3(draft))}
        onKeyUp={() => draft !== value && onCommit(r3(draft))}
        className="h-1 flex-1 cursor-pointer accent-[var(--primary)]"
        aria-label={name}
      />
      <Input
        type="number"
        step={range.step}
        value={draft}
        onChange={(e) => setDraft(Number(e.target.value))}
        onBlur={() => draft !== value && onCommit(r3(draft))}
        onKeyDown={(e) => e.key === "Enter" && (e.currentTarget as HTMLInputElement).blur()}
        className="tc h-7 w-16 px-1.5 text-[12px] md:text-[12px]"
      />
    </div>
  );
}

/** A GSAP ease by name: the usual ones as chips, and any other typed. */
export function EaseField({ value, onCommit }: { value: string; onCommit: (v: string) => void }) {
  return (
    <div className="space-y-1.5">
      <ChoiceField value={value} options={EASES.includes(value) || !value ? EASES : [...EASES, value]} onCommit={onCommit} />
      <TextField value={value} onCommit={onCommit} />
    </div>
  );
}

export function ChoiceField({ value, options, onCommit }: { value: string; options: string[]; onCommit: (v: string) => void }) {
  return (
    <div className="flex flex-wrap gap-1">
      {options.map((o) => (
        <button key={o} type="button" onClick={() => o !== value && onCommit(o)} className={cn("tc rounded-md border px-2 py-0.5 text-[12px] transition-colors", o === value ? "border-primary bg-primary/15 text-primary" : "text-muted-foreground hover:text-foreground")}>
          {o}
        </button>
      ))}
    </div>
  );
}

/** What a cue is on: region names as chips, joined as the project joins them (`,` or `+`; HomeStudio's own kinds `+`), and the regions its shot records to add. */
export function TargetField({ value, regions, join, names, onCommit }: { value: string; regions: string[]; join?: "+"; /** The owner's name for a region by its id (P1: Ben): said beside it. */ names?: Record<string, string>; onCommit: (v: string) => void }) {
  const sep = join ?? (value.includes("+") ? "+" : ",");
  const on = value.split(/[,+]/).map((s) => s.trim()).filter(Boolean);
  const rest = regions.filter((r) => !on.includes(r));
  const [adding, setAdding] = useState("");
  const set = (next: string[]) => onCommit(next.join(sep));
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap gap-1">
        {on.length === 0 && <span className="text-[12px] text-muted-foreground">the whole picture</span>}
        {on.map((r) => (
          <span key={r} className="tc inline-flex items-center gap-1 rounded-md border border-chart-2/40 bg-chart-2/10 px-1.5 py-0.5 text-[12px]">
            {regionWords(r, names ?? {})}
            <button type="button" onClick={() => set(on.filter((x) => x !== r))} aria-label={`Not on ${r}`} className="text-muted-foreground hover:text-foreground">
              <X className="size-2.5" />
            </button>
          </span>
        ))}
      </div>
      <form
        className="flex gap-1"
        onSubmit={(e) => {
          e.preventDefault();
          if (adding.trim()) set([...on, adding.trim()]);
          setAdding("");
        }}
      >
        <Input list="studio-regions" value={adding} onChange={(e) => setAdding(e.target.value)} placeholder={rest.length ? `add a region (${rest.length})` : "add a region"} className="tc h-7 text-[12px] md:text-[12px]" />
        <datalist id="studio-regions">
          {rest.map((r) => (
            <option key={r} value={r} label={regionWords(r, names ?? {})} />
          ))}
        </datalist>
        <Button type="submit" size="icon-sm" variant="outline" disabled={!adding.trim()} aria-label="Add the region">
          <Plus />
        </Button>
      </form>
    </div>
  );
}

/** A box as four shares of what it's on, typed as percentages. */
function BoxField({ value, onCommit }: { value: string; onCommit: (v: string) => void }) {
  const n = value.split(",").map(Number);
  const box = n.length === 4 && n.every(Number.isFinite) ? n : [0, 0, 1, 1];
  return (
    <div className="grid grid-cols-4 gap-1">
      {(["x", "y", "w", "h"] as const).map((k, i) => (
        <label key={k} className="relative">
          <span className="tc pointer-events-none absolute left-1.5 top-1/2 -translate-y-1/2 text-[12px] text-muted-foreground">{k}</span>
          <PercentInput value={box[i]!} onCommit={(v) => onCommit(box.map((b, j) => r3(j === i ? v : b)).join(","))} />
        </label>
      ))}
    </div>
  );
}

function PercentInput({ value, onCommit }: { value: number; onCommit: (share: number) => void }) {
  const [draft, setDraft] = useState(String(Math.round(value * 1000) / 10));
  useEffect(() => setDraft(String(Math.round(value * 1000) / 10)), [value]);
  const commit = () => {
    const n = Number(draft);
    if (Number.isFinite(n) && n / 100 !== value) onCommit(Math.max(0, Math.min(100, n)) / 100);
  };
  return <Input type="number" step={1} value={draft} onChange={(e) => setDraft(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === "Enter" && commit()} className="tc h-7 pl-4 pr-1 text-[12px] md:text-[12px]" />;
}

const PLACES = [
  ["top", "Top"],
  ["above", "Above it"],
  ["middle", "Middle"],
  ["below", "Below it"],
  ["bottom", "Bottom"],
] as const;

/** Where the words sit: by the box, or at the top, middle or bottom of the picture. A spot of its own reads as such. */
function PlaceField({ value, onCommit }: { value: string; onCommit: (v: string) => void }) {
  const spot = /^-?[\d.]+,-?[\d.]+$/.test(value);
  return (
    <div className="flex flex-wrap items-center gap-1">
      {PLACES.map(([v, label]) => (
        <button key={v} type="button" onClick={() => v !== value && onCommit(v)} className={cn("rounded-md border px-2 py-0.5 text-[12px] transition-colors", v === value ? "border-primary bg-primary/15 text-primary" : "text-muted-foreground hover:text-foreground")}>
          {label}
        </button>
      ))}
      <button type="button" onClick={() => !spot && onCommit("0.5,0.8")} className={cn("flex items-center gap-1 rounded-md border px-2 py-0.5 text-[12px] transition-colors", spot ? "border-primary bg-primary/15 text-primary" : "text-muted-foreground hover:text-foreground")} title={spot ? `At ${value}` : "A spot of its own"}>
        <AlignVerticalJustifyCenter className="size-3" /> {spot ? value : "Spot"}
      </button>
    </div>
  );
}

function AddProp({ offered, onAdd }: { offered: string[]; onAdd: (name: string) => void }) {
  const [name, setName] = useState("");
  const ok = /^[a-z][a-z0-9-]*$/.test(name) && !name.startsWith("hf-");
  return (
    <form
      className="flex gap-1 pt-1"
      onSubmit={(e) => {
        e.preventDefault();
        if (ok) onAdd(name);
        setName("");
      }}
    >
      <Input list="studio-props" value={name} onChange={(e) => setName(e.target.value.toLowerCase())} placeholder={offered.length ? `add a property (${offered.slice(0, 3).join(", ")}…)` : "add a property"} className="tc h-7 text-[12px] md:text-[12px]" />
      <datalist id="studio-props">
        {offered.map((p) => (
          <option key={p} value={p} />
        ))}
      </datalist>
      <Button type="submit" size="icon-sm" variant="outline" disabled={!ok} aria-label="Add the property">
        <Plus />
      </Button>
    </form>
  );
}

/** Which of its scene's variables a cue's words show (`data-var-text`), or its own words. */
function BindVariable({ variables, value, onChange }: { variables: CompositionVariable[]; value: string | null; onChange: (id: string | null) => void }) {
  return (
    <select
      value={value ?? ""}
      onChange={(e) => onChange(e.target.value || null)}
      className={cn("tc h-6 max-w-40 rounded-md border bg-card px-1.5 text-[12px] outline-none focus-visible:ring-2 focus-visible:ring-ring", value ? "border-primary/60 text-primary" : "text-muted-foreground")}
      aria-label="Words from a variable"
      title="Show one of its scene's variables instead of its own words"
    >
      <option value="">Typed here</option>
      {variables.map((v) => (
        <option key={v.id} value={v.id}>
          = {v.label}
        </option>
      ))}
    </select>
  );
}
