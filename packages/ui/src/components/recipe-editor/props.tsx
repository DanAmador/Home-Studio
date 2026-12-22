import { Plus, RotateCcw, X } from "lucide-react";
import type { CatalogEntry, ParameterSpec, Problem, ValueTypeSpec } from "@homestudio/contract";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { sameValue } from "@/lib/params";
import { cn } from "@/lib/utils";
import { CamLookRows, isCamText } from "./cam-look";
import type { CatalogView } from "./doc";
import { ColourField, EntriesField, entriesFor, NumberField, Pick, StepsField, TuningField, type Step } from "./fields";
import type { RecipeHints, Values } from "./hints";
import { knobsText, tuningKnobs } from "./knobs";
import { SavedPicker, SaveValue, type SavedCtx } from "./vary/saved";
import { fieldsFor, whoEntries, whoOf } from "../studio/schedule";

/** A property of a lane: one parameter that isn't a time, edited by the kind the contract gives it. */

/** What the property editors need to know about where they sit. */
export interface PropCtx {
  catalog: CatalogView;
  valueTypes: ValueTypeSpec[];
  hints: RecipeHints;
  /** Values saved by name, to save one or pick one; absent where saving isn't offered. */
  saved?: SavedCtx;
  /**
   * The bodies the shot has, as its data track's regions name them: what a camera key's Look at may
   * point at. Absent where nothing knows them yet, and the picker then offers only what the keys name.
   */
  bodies?: string[];
}

type Obj = Record<string, unknown>;

/** A value of a declared value type in one line: its fields' values, the catalog's titles where it has them. */
function valueText(type: ValueTypeSpec, value: Obj, catalog: CatalogEntry[] | null): string {
  const part = (field: ParameterSpec): string | null => {
    const v = value[field.name];
    if (v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0)) return null;
    const title = (id: unknown) => (field.type.kind === "entry" || field.type.kind === "entries" ? (catalog?.find((e) => e.kind === (field.type as { of: string }).of && e.id === id)?.title ?? String(id)) : String(id));
    if (Array.isArray(v)) return v.map((x) => (typeof x === "object" && x !== null ? stepText(x as Obj) : title(x))).join("+");
    if (typeof v === "object") return field.type.kind === "tuning" ? knobsText(v as Obj) : JSON.stringify(v);
    return title(v);
  };
  return type.fields.map(part).filter((p): p is string => p !== null).join(" · ");
}

/** A step in a few words: `Vortex (1.radius 6)`. */
function stepText(step: Obj): string {
  const name = String(step.step ?? JSON.stringify(step));
  const knobs = step.knobs && typeof step.knobs === "object" ? knobsText(step.knobs as Obj) : "";
  return knobs ? `${name} (${knobs})` : name;
}

/** One value of a declared value type (a game's weapon), edited field by field from the type's own declaration. */
function ValueEditor({ type, value, onChange, ctx, label, invalid, onRemove }: { type: ValueTypeSpec; value: Obj; onChange: (v: Obj) => void; ctx: PropCtx; label?: string; invalid: boolean; onRemove?: () => void }) {
  const set = (name: string, v: unknown) => {
    const next = { ...value };
    const empty = v === undefined || v === "" || (Array.isArray(v) && v.length === 0);
    if (empty && !type.fields.find((f) => f.name === name)?.required) delete next[name];
    else next[name] = v;
    onChange(next);
  };
  const text = valueText(type, value, ctx.catalog.entries);
  // A schedule's action (t, who, do): one of the provider's verbs shows only its own fields.
  const action = ["t", "who", "do"].every((n) => type.fields.some((f) => f.name === n));
  const fields = action ? fieldsFor(type, value.do, ctx.catalog.entries) : type.fields;
  return (
    <div className={cn("space-y-1.5 rounded-lg border bg-card/40 p-2", invalid && "border-destructive/50")}>
      <div className="flex items-center gap-2">
        {label && <span className="legend">{label}</span>}
        <span className="tc ml-auto min-w-0 truncate text-[10px] text-muted-foreground" title={JSON.stringify(value)}>
          {text}
        </span>
        {ctx.saved && <SaveValue saved={ctx.saved} type={type.name} value={value} />}
        {onRemove && (
          <button type="button" aria-label={`Remove ${label ?? "it"}`} onClick={onRemove} className="grid size-5 shrink-0 place-items-center rounded text-muted-foreground hover:text-foreground">
            <X className="size-3" />
          </button>
        )}
      </div>
      {fields.map((f) => {
        // A provider verb's who, when it names a catalog kind: a pick of that kind's entries (`part:Battery`), not a text box.
        const of = action && f.name === "who" ? whoEntries(String(value.do ?? ""), ctx.catalog.entries) : null;
        return (
          <div key={f.name} className="grid grid-cols-[3.25rem_minmax(0,1fr)] items-start gap-x-2" title={f.about}>
            <span className="legend pt-1.5">{f.title ?? f.name}</span>
            <div className="min-w-0">
              {of ? (
                <Pick
                  options={of}
                  value={of.find((e) => whoOf(e) === value.who)?.id ?? (typeof value.who === "string" && value.who ? value.who : null)}
                  onPick={(id) => set("who", whoOf(of.find((e) => e.id === id) ?? { kind: of[0]!.kind, id }))}
                  placeholder="Not set"
                  catalog={ctx.catalog}
                  className="max-w-56"
                />
              ) : (
                <PropertyControl spec={f} value={value[f.name]} onChange={(v) => set(f.name, v)} ctx={ctx} invalid={false} within={{ type, value }} />
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** A list of values of a declared value type: each its own editor, with a pick of its first entry to add one. */
function ValuesField({ spec, value, onChange, ctx, invalid }: { spec: ParameterSpec; value: Obj[]; onChange: (v: Obj[]) => void; ctx: PropCtx; invalid: boolean }) {
  const t = spec.type;
  if (t.kind !== "values") return null;
  const type = ctx.valueTypes.find((v) => v.name === t.name);
  if (!type) return <span className="tc text-[10px] text-muted-foreground">value type {t.name} isn't declared</span>;
  // A new value starts from its first catalog field (a weapon from its item); a type without one starts empty.
  const first = type.fields.find((f) => f.type.kind === "entry" && f.required) ?? type.fields.find((f) => f.type.kind === "entry");
  const firstOptions = first?.type.kind === "entry" ? entriesFor(ctx.catalog, first.type.of, first.type.tag) : [];
  const labelOf = (i: number) => ctx.hints.itemLabel?.(spec, i) ?? `${type.title ?? type.name} ${i + 1}`;
  const full = t.max !== undefined && value.length >= t.max;
  const addLabel = ctx.hints.itemLabel?.(spec, value.length) ?? (type.title ?? type.name).toLowerCase();
  const trigger = (
    <span className="tc inline-flex h-6 items-center gap-1 rounded-md border border-dashed px-1.5 text-[10.5px] text-muted-foreground transition-colors hover:border-foreground/40 hover:text-foreground">
      <Plus className="size-3" /> {addLabel}
    </span>
  );
  return (
    <div className="space-y-1.5">
      {value.map((v, i) => (
        <ValueEditor
          key={i}
          type={type}
          value={v}
          label={labelOf(i)}
          ctx={ctx}
          invalid={invalid}
          onChange={(nv) => onChange(value.map((x, j) => (j === i ? nv : x)))}
          onRemove={() => onChange(value.filter((_, j) => j !== i))}
        />
      ))}
      {!full && ctx.saved && <SavedPicker saved={ctx.saved} type={type.name} onPick={(v) => onChange([...value, v as Obj])} />}
      {!full &&
        (first ? (
          <Pick options={firstOptions} value={null} catalog={ctx.catalog} onPick={(id) => onChange([...value, { [first.name]: id }])} trigger={trigger} />
        ) : (
          <button type="button" onClick={() => onChange([...value, {}])} className="outline-none">
            {trigger}
          </button>
        ))}
    </div>
  );
}

/** The editor for one parameter, by its kind. A field of a value is given the value it sits in (`within`), where its other fields can say what it takes. */
export function PropertyControl({ spec, value, onChange, ctx, invalid, within }: { spec: ParameterSpec; value: unknown; onChange: (v: unknown) => void; ctx: PropCtx; invalid: boolean; within?: { type: ValueTypeSpec; value: Obj } }) {
  const t = spec.type;
  switch (t.kind) {
    case "number":
    case "integer":
      return <NumberField value={typeof value === "number" ? value : 0} onChange={onChange} unit={"unit" in t ? t.unit : undefined} min={t.min} max={t.max} step={t.kind === "integer" ? 1 : 0.1} />;
    case "boolean":
      return (
        <div className="flex items-center gap-2 pt-1">
          <Switch aria-label={`${spec.name} on or off`} size="sm" checked={value === true} onCheckedChange={onChange} />
          <span className="tc text-[10px] text-muted-foreground">{value === true ? "on" : "off"}</span>
        </div>
      );
    case "text": {
      const text = typeof value === "string" ? value : "";
      // A producer's camera keys get a Look at picker under the box, which still edits every field.
      return (
        <div className="space-y-1.5">
          <Input value={text} onChange={(e) => onChange(e.target.value)} aria-invalid={invalid} className="h-7 px-2 text-xs md:text-xs" />
          {isCamText(spec) && <CamLookRows cam={text} bodies={ctx.bodies ?? []} onChange={onChange} />}
        </div>
      );
    }
    case "size":
      return <Input value={typeof value === "string" ? value : ""} onChange={(e) => onChange(e.target.value)} placeholder="1920x1080" aria-invalid={invalid} className="tc h-7 w-28 px-2 text-xs md:text-xs" />;
    case "colour":
      return <ColourField value={typeof value === "string" ? value : ""} onChange={onChange} />;
    case "choice":
      return (
        <Select value={typeof value === "string" ? value : ""} onValueChange={onChange}>
          <SelectTrigger size="sm" className="h-7 text-xs">
            <SelectValue placeholder="Choose one" />
          </SelectTrigger>
          <SelectContent>
            {t.options.map((o) => (
              <SelectItem key={o.id} value={o.id}>
                {o.title ?? o.id}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      );
    case "choices": {
      const picked = Array.isArray(value) ? (value as string[]) : [];
      return (
        <div className="flex flex-wrap gap-1">
          {t.options.map((o) => {
            const on = picked.includes(o.id);
            return (
              <button
                key={o.id}
                type="button"
                aria-pressed={on}
                onClick={() => onChange(on ? picked.filter((p) => p !== o.id) : [...picked, o.id])}
                className={cn("tc h-6 rounded-md border px-1.5 text-[11px] transition-colors", on ? "border-primary/70 bg-primary/12 text-primary" : "text-muted-foreground hover:text-foreground")}
              >
                {o.title ?? o.id}
              </button>
            );
          })}
        </div>
      );
    }
    case "entry":
      return <Pick options={entriesFor(ctx.catalog, t.of, t.tag)} value={typeof value === "string" && value ? value : null} onPick={onChange} placeholder="Not set" catalog={ctx.catalog} invalid={invalid} className="max-w-56" />;
    case "entries":
      return <EntriesField value={Array.isArray(value) ? (value as string[]) : []} onChange={onChange} of={t.of} tag={t.tag} max={t.max} catalog={ctx.catalog} invalid={invalid} />;
    case "steps":
      return <StepsField value={Array.isArray(value) ? (value as Step[]) : []} onChange={onChange} of={t.of} max={t.max} catalog={ctx.catalog} invalid={invalid} />;
    case "tuning":
      return (
        <TuningField
          value={value}
          onChange={onChange}
          catalog={ctx.catalog}
          knobs={tuningKnobs(t, ctx.catalog.entries, ctx.hints.tuningKind, within)}
          empty={t.from ? (within?.value[t.from] ? "It has no knobs." : `Pick its ${t.from} first.`) : undefined}
        />
      );
    case "values":
      return <ValuesField spec={spec} value={Array.isArray(value) ? (value as Obj[]) : []} onChange={onChange} ctx={ctx} invalid={invalid} />;
    case "value": {
      const type = ctx.valueTypes.find((v) => v.name === t.name);
      if (!type) return null;
      return (
        <div className="space-y-1.5">
          <ValueEditor type={type} value={(value ?? {}) as Obj} onChange={onChange} ctx={ctx} invalid={invalid} />
          {ctx.saved && <SavedPicker saved={ctx.saved} type={type.name} onPick={(v) => onChange(v)} label="Use a saved one" />}
        </div>
      );
    }
    case "times":
      return <span className="tc text-[10px] text-muted-foreground">keyframes on the timeline</span>;
    case "numbers": {
      // A vector or a quaternion, written with commas; it's kept as typed until every part is a number.
      const shown = Array.isArray(value) ? (value as number[]).join(", ") : "";
      return (
        <Input
          key={shown}
          defaultValue={shown}
          onBlur={(e) => {
            const parts = e.target.value.split(",").map((p) => p.trim()).filter(Boolean).map(Number);
            if (parts.every((n) => Number.isFinite(n)) && (t.length === undefined || parts.length === t.length)) onChange(parts);
          }}
          aria-invalid={invalid}
          className="tc h-7 px-2 text-xs md:text-xs"
        />
      );
    }
  }
}

/** Kinds whose editor wants the whole width, with its label above. */
const BLOCK = new Set(["values", "value", "steps", "entries", "tuning", "choices"]);

/** A property with its name, a way back when it differs from where it started, and what check said about it. */
export function PropertyRow({
  spec,
  values,
  base,
  onChange,
  onReset,
  ctx,
  problems,
  stale,
  title,
  hint,
}: {
  spec: ParameterSpec;
  values: Values;
  /** Where it started: the picked shot's value, or the default. */
  base: unknown;
  onChange: (v: unknown) => void;
  onReset: () => void;
  ctx: PropCtx;
  problems: Problem[];
  stale: boolean;
  title: string;
  hint: string;
}) {
  const value = values[spec.name];
  const changed = !sameValue(spec, value, base);
  const block = BLOCK.has(spec.type.kind);
  const bad = problems.length > 0;
  return (
    <div className={cn("rounded-md py-1", bad && "bg-destructive/[0.06] outline outline-1 outline-destructive/40", stale && bad && "opacity-70")}>
      <div className={cn(block ? "space-y-1" : "grid grid-cols-[5.5rem_minmax(0,1fr)] items-start gap-x-2")}>
        <div className={cn("flex min-w-0 items-center gap-1", !block && "pt-1")} title={hint}>
          <span className={cn("truncate text-[11.5px]", bad ? "text-destructive" : "text-foreground/90")}>{title}</span>
          {changed && (
            <button type="button" onClick={onReset} aria-label={`Put ${title} back`} title="Back to how it started" className="shrink-0 text-primary/80 hover:text-primary">
              <RotateCcw className="size-3" />
            </button>
          )}
        </div>
        <div className="min-w-0">
          <PropertyControl spec={spec} value={value} onChange={onChange} ctx={ctx} invalid={bad} />
        </div>
      </div>
      {bad && (
        <ul className="mt-1 space-y-0.5 pl-1">
          {problems.map((p, i) => (
            <li key={i} className="text-[10.5px] leading-snug text-destructive">
              {p.message}
              {p.allowed && p.allowed.length > 0 && (
                <span className="tc ml-1 text-[9.5px] text-destructive/70">
                  allowed: {p.allowed.slice(0, 8).join(", ")}
                  {p.allowed.length > 8 ? "…" : ""}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** A set of choices that names lanes, as a switch on one of them (`explosive` naming the fat body). */
export function LaneSwitch({ spec, lane, value, onChange, title, hint }: { spec: ParameterSpec; lane: string; value: unknown; onChange: (v: string[]) => void; title: string; hint: string }) {
  const list = Array.isArray(value) ? (value as string[]) : [];
  const on = list.includes(lane);
  return (
    <div className="flex items-center gap-2 py-1" title={hint}>
      <span className="w-[5.5rem] truncate text-[11.5px] text-foreground/90">{title}</span>
      <Switch size="sm" aria-label={`${title}: ${spec.name} names ${lane}`} checked={on} onCheckedChange={(c) => onChange(c ? [...list, lane] : list.filter((r) => r !== lane))} />
      <span className="tc text-[10px] text-muted-foreground">{on ? "on" : "off"}</span>
    </div>
  );
}
