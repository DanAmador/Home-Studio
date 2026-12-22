import { useState, type ReactNode } from "react";
import { ArrowLeft, ArrowRight, ChevronsUpDown, Plus, X } from "lucide-react";
import type { CatalogEntry } from "@homestudio/contract";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import type { CatalogView } from "./doc";
import { knobsOf, knobText, offered, shortTitle, spotsOf, spotTitle, startOf, stepEntry, type Knob, type KnobValues } from "./knobs";

/** The small editors a property is built from: a catalog pick, a number, a colour, a list of entries, knobs and steps. */

export const entriesFor = (catalog: CatalogView, of: string, tag?: string): CatalogEntry[] => {
  const ofKind = (catalog.entries ?? []).filter((e) => e.kind === of);
  return tag ? ofKind.filter((e) => e.tags.includes(tag)) : ofKind;
};

/** A searchable pick from catalog entries. */
export function Pick({
  options,
  value,
  onPick,
  placeholder = "Pick",
  trigger,
  invalid,
  disabledIds,
  className,
  catalog,
}: {
  options: CatalogEntry[];
  value: string | null;
  onPick: (id: string) => void;
  placeholder?: string;
  trigger?: ReactNode;
  invalid?: boolean;
  disabledIds?: Set<string>;
  className?: string;
  catalog?: CatalogView;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const typed = search.trim();
  const current = value ? options.find((o) => o.id === value) : null;
  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) setSearch("");
      }}
    >
      <PopoverTrigger asChild>
        {trigger ? (
          <button type="button" className="outline-none">{trigger}</button>
        ) : (
          <Button type="button" variant="outline" size="sm" aria-invalid={invalid} className={cn("h-7 min-w-0 justify-between gap-1 px-2 text-xs font-normal", className)}>
            <span className={cn("truncate", !value && "text-muted-foreground")}>{value ? (current?.title ?? value) : placeholder}</span>
            <ChevronsUpDown className="size-3 opacity-50" />
          </Button>
        )}
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[20rem] max-w-[calc(100vw-2rem)] p-0">
        <Command>
          <CommandInput autoFocus placeholder="Search the catalog" value={search} onValueChange={setSearch} />
          <CommandList className="max-h-72">
            <CommandEmpty>
              {options.length > 0 ? (
                "Nothing matches."
              ) : (
                <div className="space-y-2 px-3 text-xs text-muted-foreground">
                  <p>{catalog?.unavailable ?? (catalog?.entries === null ? "Loading the catalog." : "The catalog has nothing of this kind.")}</p>
                  {typed && (
                    <Button type="button" size="sm" variant="outline" onClick={() => (onPick(typed), setOpen(false))}>
                      Use "{typed}" as typed
                    </Button>
                  )}
                </div>
              )}
            </CommandEmpty>
            {options.map((e) => (
              <CommandItem
                key={e.id}
                value={e.id}
                keywords={[e.title, ...e.tags]}
                disabled={disabledIds?.has(e.id)}
                data-checked={e.id === value}
                onSelect={() => {
                  onPick(e.id);
                  setOpen(false);
                }}
              >
                <div className="min-w-0">
                  <div className="flex items-baseline gap-2">
                    <span className="truncate">{e.title}</span>
                    {e.title !== e.id && <span className="tc text-[10px] text-muted-foreground">{e.id}</span>}
                  </div>
                  {e.text && <p className="line-clamp-1 text-xs text-muted-foreground">{e.text}</p>}
                </div>
              </CommandItem>
            ))}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

export function NumberField({ value, onChange, unit, min, max, step = 0.1, className }: { value: number; onChange: (n: number) => void; unit?: string; min?: number; max?: number; step?: number; className?: string }) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <div className="flex items-center gap-1">
      <Input
        type="number"
        value={draft ?? String(value)}
        min={min}
        max={max}
        step={step}
        onChange={(e) => {
          setDraft(e.target.value);
          const n = Number(e.target.value);
          if (e.target.value !== "" && Number.isFinite(n)) onChange(n);
        }}
        onBlur={() => setDraft(null)}
        className={cn("tc h-7 w-[4.5rem] px-2 text-xs md:text-xs", className)}
      />
      {unit && <span className="tc text-[10px] text-muted-foreground">{unit}</span>}
    </div>
  );
}

export function ColourField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const ok = /^#[0-9a-f]{6}$/i.test(value);
  return (
    <div className="flex items-center gap-1.5">
      <input
        type="color"
        aria-label="Pick a colour"
        value={ok ? value.toLowerCase() : "#000000"}
        onChange={(e) => onChange(e.target.value.toUpperCase())}
        className="h-7 w-9 cursor-pointer rounded-md border border-input bg-transparent p-0.5"
      />
      <Input value={value} onChange={(e) => onChange(e.target.value)} placeholder="#RRGGBB" aria-invalid={!ok && value !== ""} className="tc h-7 w-24 px-2 text-xs md:text-xs" />
    </div>
  );
}

/** A chip's small buttons: faint until the chip is hovered or has focus, and always reachable by Tab. */
const REVEAL = "rounded text-muted-foreground opacity-0 outline-none transition-opacity hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring group-hover/chip:opacity-100 group-focus-within/chip:opacity-100";

/** Ordered catalog entries as chips: repeats allowed, reorderable, with a picker to add. */
export function EntriesField({ value, onChange, of, tag, max, catalog, invalid, noun }: { value: string[]; onChange: (v: string[]) => void; of: string; tag?: string; max?: number; catalog: CatalogView; invalid?: boolean; noun?: string }) {
  const options = entriesFor(catalog, of, tag);
  const all = entriesFor(catalog, of);
  const full = max !== undefined && value.length >= max;
  const move = (from: number, to: number) => {
    const next = value.slice();
    next.splice(to, 0, next.splice(from, 1)[0]!);
    onChange(next);
  };
  return (
    <div className="flex flex-wrap items-center gap-1">
      {value.map((id, i) => {
        const e = all.find((x) => x.id === id);
        const bad = !all.some((x) => x.id === id) && all.length > 0;
        return (
          <span key={`${i}-${id}`} title={e?.text ?? undefined} className={cn("group/chip tc inline-flex h-6 items-center gap-0.5 rounded-md border bg-card/70 pl-1.5 pr-0.5 text-[11px]", bad && "border-destructive/60 text-destructive")}>
            {i > 0 && (
              <button type="button" aria-label={`Move ${e?.title ?? id} earlier`} onClick={() => move(i, i - 1)} className={REVEAL}>
                <ArrowLeft className="size-3" />
              </button>
            )}
            {e?.title ?? id}
            {i < value.length - 1 && (
              <button type="button" aria-label={`Move ${e?.title ?? id} later`} onClick={() => move(i, i + 1)} className={REVEAL}>
                <ArrowRight className="size-3" />
              </button>
            )}
            <button type="button" aria-label={`Remove ${e?.title ?? id}`} onClick={() => onChange(value.filter((_, j) => j !== i))} className="grid size-4 place-items-center rounded text-muted-foreground hover:text-foreground">
              <X className="size-3" />
            </button>
          </span>
        );
      })}
      <Pick
        options={options}
        value={null}
        onPick={(id) => onChange([...value, id])}
        catalog={catalog}
        invalid={invalid}
        disabledIds={full ? new Set(options.map((o) => o.id)) : undefined}
        trigger={
          <span className={cn("tc inline-flex h-6 items-center gap-1 rounded-md border border-dashed px-1.5 text-[10.5px] text-muted-foreground transition-colors hover:border-foreground/40 hover:text-foreground", full && "opacity-40")}>
            <Plus className="size-3" /> {full ? `max ${max}` : (noun ?? "add")}
          </span>
        }
      />
    </div>
  );
}

/** A knob's value, edited by its type within its range. */
function KnobControl({ knob, value, onChange, catalog }: { knob: Knob | undefined; value: unknown; onChange: (v: unknown) => void; catalog: CatalogView }) {
  const type = knob?.type ?? (typeof value === "boolean" ? "boolean" : typeof value === "string" ? "choice" : "number");
  switch (type) {
    case "boolean":
      return <Switch size="sm" checked={value === true} onCheckedChange={onChange} aria-label={knob?.title} />;
    case "choice":
      return knob?.options?.length ? (
        <Select value={typeof value === "string" ? value : ""} onValueChange={onChange}>
          <SelectTrigger size="sm" className="h-6 text-[11px]">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {knob.options.map((o) => (
              <SelectItem key={o} value={o}>
                {o}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : (
        <Input value={typeof value === "string" ? value : ""} onChange={(e) => onChange(e.target.value)} className="tc h-6 w-28 px-2 text-[11px] md:text-[11px]" />
      );
    case "entry":
      return <Pick options={entriesFor(catalog, knob?.of ?? "item", knob?.tag)} value={typeof value === "string" && value ? value : null} onPick={onChange} catalog={catalog} className="h-6 max-w-44" />;
    default:
      return (
        <NumberField value={typeof value === "number" ? value : 0} onChange={onChange} unit={knob?.unit} min={knob?.min} max={knob?.max} step={type === "integer" ? 1 : 0.1} className="h-6 w-16" />
      );
  }
}

/**
 * The knobs changed from what the data authored, as `{id: value}`: each by its type, the authored
 * value beside it, and a pick of the rest to add one. Tuning, an item's own knobs and a step's
 * knobs are all this. With no list of knobs (`knobs` null) one is added by typing its name.
 */
export function KnobsField({ value, onChange, knobs, catalog, empty }: { value: KnobValues; onChange: (v: KnobValues) => void; knobs: Knob[] | null; catalog: CatalogView; empty?: string }) {
  const [typed, setTyped] = useState("");
  const set = (id: string, v: unknown) => onChange({ ...value, [id]: v });
  const remove = (id: string) => onChange(Object.fromEntries(Object.entries(value).filter(([x]) => x !== id)));
  const rest = knobs ? offered(knobs, value) : [];
  // The picker shows catalog entries; a knob is one in all but name.
  const asEntries = rest.map((k): CatalogEntry => ({ kind: "knob", id: k.id, title: k.title, text: k.text ?? null, tags: k.on ? [k.on] : [], facts: {}, picture: null }));
  const add = (id: string) => {
    const knob = knobs?.find((k) => k.id === id);
    set(id, knob ? startOf(knob) : 1);
  };
  return (
    <div className="space-y-1">
      {Object.entries(value).map(([id, v]) => {
        const knob = knobs?.find((k) => k.id === id);
        const unknown = knobs !== null && !knob;
        return (
          <div key={id} className="flex items-center gap-1.5" title={knob?.text ?? (unknown ? "Not one of its knobs" : undefined)}>
            <span className={cn("tc min-w-0 flex-1 leading-tight", unknown && "text-destructive")}>
              {knob?.on && <span className="block truncate text-[9px] text-muted-foreground">{knob.on}</span>}
              <span className="block truncate text-[11px]">{knob ? shortTitle(knob) : id}</span>
            </span>
            {knob?.value !== undefined && knob.value !== null && knob.value !== v && <span className="tc shrink-0 text-[9.5px] text-muted-foreground">was {knobText(knob.value)}</span>}
            <KnobControl knob={knob} value={v} onChange={(n) => set(id, n)} catalog={catalog} />
            <button type="button" aria-label={`Remove ${knob?.title ?? id}`} onClick={() => remove(id)} className="text-muted-foreground hover:text-foreground">
              <X className="size-3" />
            </button>
          </div>
        );
      })}
      {knobs ? (
        knobs.length > 0 ? (
          <Pick
            options={asEntries}
            value={null}
            catalog={catalog}
            onPick={add}
            trigger={
              <span className="tc inline-flex h-6 items-center gap-1 rounded-md border border-dashed px-1.5 text-[10.5px] text-muted-foreground hover:border-foreground/40 hover:text-foreground">
                <Plus className="size-3" /> knob
              </span>
            }
          />
        ) : (
          empty && <span className="tc text-[10px] text-muted-foreground">{empty}</span>
        )
      ) : (
        <form
          className="flex items-center gap-1"
          onSubmit={(e) => {
            e.preventDefault();
            if (typed.trim()) add(typed.trim());
            setTyped("");
          }}
        >
          <Input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="knob name" className="tc h-6 w-32 px-2 text-[11px] md:text-[11px]" />
          <Button type="submit" size="xs" variant="outline" disabled={!typed.trim()}>
            <Plus /> knob
          </Button>
        </form>
      )}
    </div>
  );
}

/** One step: the entry it is, where it goes, and the knobs it changes. Older steps wrote their arguments beside `step`. */
export interface Step {
  step: string;
  at?: string;
  knobs?: KnobValues;
  [arg: string]: unknown;
}

/** An ordered list of steps, each a catalog entry put at one of its spots with any of its knobs changed. */
export function StepsField({ value, onChange, of, max, catalog, invalid }: { value: Step[]; onChange: (v: Step[]) => void; of: string; max?: number; catalog: CatalogView; invalid?: boolean }) {
  const options = entriesFor(catalog, of);
  const full = max !== undefined && value.length >= max;
  return (
    <div className="space-y-1">
      {value.map((s, i) => {
        const entry = stepEntry(options, s.step);
        const spots = spotsOf(entry);
        const set = (patch: Partial<Step>) => onChange(value.map((x, j) => (j === i ? tidy({ ...x, ...patch }) : x)));
        // What an older step wrote beside its name (`{"step": "slow", "speed": 4}`), shown as it is.
        const older = Object.entries(s).filter(([k]) => k !== "step" && k !== "at" && k !== "knobs");
        return (
          <div key={i} className={cn("space-y-1 rounded-md border bg-card/50 py-1 pl-1.5 pr-0.5", !entry && options.length > 0 && "border-destructive/50")} title={entry?.text ?? undefined}>
            <div className="flex flex-wrap items-center gap-1">
              <span className="tc w-3 text-[9.5px] text-muted-foreground">{i + 1}</span>
              <span className="tc text-[11px]">{entry?.title ?? s.step}</span>
              {spots.length > 1 && older.length === 0 && (
                <Select value={s.at ?? spots[0]} onValueChange={(at) => set({ at: at === spots[0] ? undefined : at })}>
                  <SelectTrigger size="sm" aria-label="Where it goes" className="h-6 text-[10.5px]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {spots.map((spot) => (
                      <SelectItem key={spot} value={spot}>
                        {spotTitle(spot)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
              {older.length > 0 && <span className="tc text-[10px] text-muted-foreground">{older.map(([k, v]) => `${k} ${knobText(v)}`).join(", ")}</span>}
              {older.length > 0 && entry && (
                <Button type="button" size="xs" variant="outline" title={`An older step: start it again as ${entry.title}`} onClick={() => set({ step: entry.id, ...Object.fromEntries(older.map(([k]) => [k, undefined])) })}>
                  edit knobs
                </Button>
              )}
              <button type="button" aria-label={`Remove ${entry?.title ?? s.step}`} onClick={() => onChange(value.filter((_, j) => j !== i))} className="ml-auto grid size-5 place-items-center rounded text-muted-foreground hover:text-foreground">
                <X className="size-3" />
              </button>
            </div>
            {entry && older.length === 0 && (
              <div className="pl-4">
                <KnobsField value={s.knobs ?? {}} onChange={(knobs) => set({ knobs })} knobs={knobsOf(entry)} catalog={catalog} />
              </div>
            )}
          </div>
        );
      })}
      <Pick
        options={options}
        value={null}
        onPick={(id) => onChange([...value, { step: id }])}
        catalog={catalog}
        invalid={invalid}
        disabledIds={full ? new Set(options.map((o) => o.id)) : undefined}
        trigger={
          <span className={cn("tc inline-flex h-6 items-center gap-1 rounded-md border border-dashed px-1.5 text-[10.5px] text-muted-foreground transition-colors hover:border-foreground/40 hover:text-foreground", full && "pointer-events-none opacity-40")}>
            <Plus className="size-3" /> step
          </span>
        }
      />
    </div>
  );
}

/** A step without what it leaves as authored: no `at` at its default, no empty `knobs`. */
function tidy(step: Step): Step {
  const out: Step = Object.fromEntries(Object.entries(step).filter(([, v]) => v !== undefined)) as Step;
  if (!out.knobs || Object.keys(out.knobs).length === 0) delete out.knobs;
  return out;
}

/** Tuning as knob values ({knob: value}); a value that is one A/B candidate's name is shown as that. */
export function TuningField({ value, onChange, catalog, knobs, empty }: { value: unknown; onChange: (v: unknown) => void; catalog: CatalogView; knobs: Knob[] | null; empty?: string }) {
  if (typeof value === "string" && value !== "") return <span className="tc text-[10px] text-muted-foreground">candidate {value}</span>;
  const map = (value && typeof value === "object" ? value : {}) as KnobValues;
  return <KnobsField value={map} onChange={onChange} knobs={knobs} catalog={catalog} empty={empty} />;
}
