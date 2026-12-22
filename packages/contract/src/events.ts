import type { DataColumn } from "./api";
import type { DataRow, EventRule } from "./generated";
import type { DataEvent, EventKind } from "./module";

/**
 * What happened in a shot, read from its data track by its recipe's declared event rules
 * (`RecipeSpec.events`). Pure, and the one piece of the contract that runs: the recipe editor draws
 * these on a shot's "What happened" row, and the engine's Script lists them as a scene's moments.
 */

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** The columns a rule reads, each with the subject its `*` stood for and what followed it. An exact name has no subject but itself. */
function matching(rule: EventRule, columns: DataColumn[]): { column: DataColumn; subject: string; rest: string }[] {
  const star = rule.columns.indexOf("*");
  if (star < 0) return columns.filter((c) => c.name === rule.columns).map((column) => ({ column, subject: column.name, rest: "" }));
  const before = rule.columns.slice(0, star);
  const after = rule.columns.slice(star + 1);
  return columns
    .filter((c) => c.name.length > before.length + after.length && c.name.startsWith(before) && c.name.endsWith(after))
    .map((column) => ({ column, subject: column.name.slice(before.length, column.name.length - after.length), rest: after }));
}

const words = (rule: EventRule, by: number | null, rest: string) =>
  (rule.detail ?? rule.label).replace("{by}", by === null ? "" : by.toFixed(1)).replace("{rest}", rest.toLowerCase());

/** `key`: what names it in its id, when its rule reads one (a web action's verb and who); else its subject. */
type Raw = Omit<DataEvent, "id" | "nth" | "of"> & { order: number; key?: string };

/** One rule over one column: the frames it fires on. */
function fire(rule: EventRule, order: number, rows: DataRow[], column: DataColumn, subject: string, rest: string): Raw[] {
  const out: Raw[] = [];
  const at = (frame: number, detail: string, who = subject): Raw => ({ kind: rule.kind, subject: who, frame, detail, order, ...(rule.minor ? { minor: true } : {}) });
  const name = column.name;
  if (rule.when === "rises") {
    let prev: number | null = null;
    for (const r of rows) {
      const v = num(r[name]);
      if (v === null) continue;
      if (prev !== null && v - prev > (rule.by ?? 0)) out.push(at(r.frame, words(rule, v - prev, rest)));
      prev = v;
    }
  } else if (rule.when === "on") {
    let prev: boolean | null = null;
    let lastChange = -Infinity;
    for (const r of rows) {
      const v = r[name];
      if (typeof v !== "boolean") continue;
      if (prev !== null && v !== prev) {
        if (v && r.frame - lastChange >= (rule.gap ?? 0)) out.push(at(r.frame, words(rule, null, rest)));
        lastChange = r.frame;
      }
      prev = v;
    }
  } else if (rule.when === "says") {
    for (const r of rows) {
      const v = r[name];
      const key = rule.key ? r[rule.key] : null;
      if (typeof v === "string" && v.trim() !== "") out.push({ ...at(r.frame, words(rule, null, rest), v), ...(typeof key === "string" && key !== "" ? { key } : {}) });
    }
  } else {
    const present = (r: DataRow, key: string) => {
      const o = r[name] as Record<string, unknown> | null | undefined;
      return !!o && typeof o === "object" && o[key] != null;
    };
    const keys = new Set<string>();
    for (const r of rows) {
      const o = r[name];
      if (o && typeof o === "object") for (const k of Object.keys(o)) keys.add(k);
    }
    for (const key of keys) {
      const here = rows.map((r) => present(r, key));
      for (let i = 1; i < rows.length; i++) {
        const frame = rows[i]!.frame;
        if (rule.when === "appears" && here[i] && !here[i - 1]) out.push(at(frame, words(rule, null, rest), key));
        // Gone for good (`gap` frames), not a flicker of the detector.
        if (rule.when === "leaves" && !here[i] && here[i - 1] && here.slice(i, i + Math.max(1, rule.gap ?? 1)).every((p) => !p)) out.push(at(frame, words(rule, null, rest), key));
      }
    }
  }
  return out;
}

/**
 * What happened in a shot, read by the recipe's declared rules (`RecipeSpec.events`): in frame
 * order, then the rules' order, then by subject. An event's id is its kind, subject and count (its
 * rule's `key` in place of the subject where the frame has one: a web action's verb and who, not its
 * words), so it stays the same in a shot filmed again, which lets a mark follow it.
 */
export function eventsByRules(rules: EventRule[], rows: DataRow[], columns: DataColumn[]): DataEvent[] {
  const raw: Raw[] = [];
  rules.forEach((rule, order) => {
    for (const { column, subject, rest } of matching(rule, columns)) {
      // Words said on a frame or two are events however rarely they come; a constant number or flag is nothing happening.
      if (column.constant && rule.when !== "says") continue;
      raw.push(...fire(rule, order, rows, column, subject, rest));
    }
  });
  raw.sort((a, b) => a.frame - b.frame || a.order - b.order || a.subject.localeCompare(b.subject));
  const count = new Map<string, number>();
  const keyOf = (e: Raw) => `${e.kind}:${e.key ?? e.subject}`;
  for (const e of raw) count.set(keyOf(e), (count.get(keyOf(e)) ?? 0) + 1);
  const seen = new Map<string, number>();
  return raw.map((r) => {
    const { order: _order, key: _key, ...e } = r;
    const k = keyOf(r);
    const nth = (seen.get(k) ?? 0) + 1;
    seen.set(k, nth);
    return { ...e, id: `${k}#${nth}`, nth, of: count.get(k)! };
  });
}

/** Each declared kind's words and icon. */
export const kindsOf = (rules: EventRule[]): Record<string, EventKind> => Object.fromEntries(rules.map((r) => [r.kind, { label: r.label, ...(r.icon ? { icon: r.icon } : {}) }]));
