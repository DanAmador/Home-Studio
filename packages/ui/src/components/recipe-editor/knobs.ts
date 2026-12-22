import type { CatalogEntry, ParameterSpec, ValueTypeSpec } from "@homestudio/contract";

/**
 * A knob: one authored number, switch, option or item a producer's data exposes, read off its
 * catalog. Tuning knobs are catalog entries of their own; a step's knobs and an item's own knobs
 * are listed in their entry's `facts.knobs`. All three are edited the same way, as a map of the
 * knobs changed: `{id: value}`.
 */
export interface Knob {
  /** The address the value is written to: a tuning field's name, or a path in a tree (`1.0.seconds`). */
  id: string;
  title: string;
  type: "number" | "integer" | "boolean" | "choice" | "entry";
  /** What it is when left alone: the authored value. */
  value?: unknown;
  min?: number;
  max?: number;
  unit?: string;
  options?: string[];
  /** For an entry: the catalog kind, and tag, it names. */
  of?: string;
  tag?: string;
  text?: string;
  /** What it sits on (a mechanism, or a tuning header), to tell two knobs of one name apart. */
  on?: string;
  /** The one number its mechanism is characterised by. */
  dial?: boolean;
  /** False for a knob the game's own menu keeps out of sight. */
  menu?: boolean;
}

export type KnobValues = Record<string, unknown>;

const TYPES = new Set<Knob["type"]>(["number", "integer", "boolean", "choice", "entry"]);
const str = (v: unknown): string | undefined => (typeof v === "string" && v !== "" ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const typeOf = (v: unknown): Knob["type"] => (TYPES.has(v as Knob["type"]) ? (v as Knob["type"]) : "number");

/** A knob descriptor from an entry's `facts.knobs`; null for one without an id. */
function fromFacts(raw: unknown): Knob | null {
  if (!raw || typeof raw !== "object") return null;
  const k = raw as Record<string, unknown>;
  const id = str(k.id);
  if (!id) return null;
  return {
    id,
    title: str(k.title) ?? id,
    type: typeOf(k.type),
    value: k.value,
    min: num(k.min),
    max: num(k.max),
    unit: str(k.unit),
    options: Array.isArray(k.options) ? k.options.map(String) : undefined,
    of: str(k.of),
    tag: str(k.tag),
    text: str(k.text),
    on: str(k.on),
    dial: k.dial === true || undefined,
    menu: k.menu === false ? false : undefined,
  };
}

/** The knobs an entry lists in its facts (a step's, an item's own), in tree order. */
export const knobsOf = (entry: CatalogEntry | undefined): Knob[] =>
  Array.isArray(entry?.facts.knobs) ? entry!.facts.knobs.map(fromFacts).filter((k): k is Knob => k !== null) : [];

/** A tuning knob, which is a catalog entry of its own. */
export function knobOfEntry(entry: CatalogEntry): Knob {
  const f = entry.facts;
  return {
    id: entry.id,
    title: entry.title,
    type: typeOf(f.type),
    value: f.value,
    min: num(f.min),
    max: num(f.max),
    options: Array.isArray(f.options) ? f.options.map(String) : undefined,
    text: entry.text ?? undefined,
    on: str(f.header),
  };
}

/** What a knob starts at once it is added: its authored value, else nothing of its type. */
export function startOf(knob: Knob): unknown {
  if (knob.value !== undefined && knob.value !== null) return knob.value;
  switch (knob.type) {
    case "boolean":
      return false;
    case "choice":
      return knob.options?.[0] ?? "";
    case "entry":
      return "";
    default:
      return knob.min ?? 0;
  }
}

/** The knobs to offer when adding one: the dials first, then what the game's menu shows, then the rest; each group in its own order. */
export function offered(knobs: Knob[], set: KnobValues): Knob[] {
  const rank = (k: Knob) => (k.dial ? 0 : k.menu === false ? 2 : 1);
  return knobs.filter((k) => !Object.hasOwn(set, k.id)).sort((a, b) => rank(a) - rank(b));
}

/** The knobs a tuning parameter edits: a catalog kind's entries, those its sibling field's entry lists, or null when nothing says which (a knob is typed by name). */
export function tuningKnobs(
  t: { knobs?: string; from?: string },
  entries: CatalogEntry[] | null,
  fallbackKind: string | undefined,
  sibling?: { type: ValueTypeSpec; value: Record<string, unknown> },
): Knob[] | null {
  if (t.from && sibling) {
    const field: ParameterSpec | undefined = sibling.type.fields.find((f) => f.name === t.from);
    const of = field && "of" in field.type ? (field.type as { of: string }).of : undefined;
    const id = sibling.value[t.from];
    if (!of || typeof id !== "string" || id === "") return [];
    return knobsOf(entries?.find((e) => e.kind === of && e.id.toLowerCase() === id.toLowerCase()));
  }
  const kind = t.knobs ?? fallbackKind;
  if (!kind) return null;
  return (entries ?? []).filter((e) => e.kind === kind).map(knobOfEntry);
}

/** A knob's title without what it sits on, which is shown apart: `Field · Radius` is `Radius` on `Field`. */
export const shortTitle = (knob: Knob): string => (knob.on && knob.title.startsWith(`${knob.on} · `) ? knob.title.slice(knob.on.length + 3) : knob.title);

/** One knob's value in a few characters: `6`, `on`, `Hook`. */
export const knobText = (v: unknown): string => (v === true ? "on" : v === false ? "off" : typeof v === "object" ? JSON.stringify(v) : String(v));

/** A map of changed knobs in one line, by title where known: `Radius 6, Seconds 2`. */
export function knobsText(values: KnobValues, knobs: Knob[] = []): string {
  return Object.entries(values)
    .map(([id, v]) => `${knobs.find((k) => k.id === id)?.title ?? id} ${knobText(v)}`)
    .join(", ");
}

/** Where a step may go, as its entry lists them (the first is the default); empty for an entry that names none. */
export const spotsOf = (entry: CatalogEntry | undefined): string[] => (Array.isArray(entry?.facts.at) ? entry!.facts.at.map(String) : []);

const SPOT_WORDS: Record<string, string> = { card: "as a card", part: "as a part", lands: "where it lands" };
export const spotTitle = (spot: string): string => SPOT_WORDS[spot] ?? spot;

/** A step's entry, matched as the producer matches it: any case. */
export const stepEntry = (options: CatalogEntry[], id: string): CatalogEntry | undefined => options.find((o) => o.id === id) ?? options.find((o) => o.id.toLowerCase() === id.toLowerCase());
