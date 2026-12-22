import type { CatalogEntry, ParameterSpec, ValueTypeSpec } from "@homestudio/contract";

/**
 * A recipe's schedule (a game producer's 504, #59): what its subjects do and when, as a list of actions of a
 * value type the producer declares, `{ t, who, do, hold? }`. The producer says what (its subjects
 * and verbs), the composition says when: a scene's GSAP labels named `do:who` are its actions, made
 * by hand or in a loop, and this reads them into the case's schedule.
 */

/**
 * One action as the case holds it: `t` in seconds of the clip. Past `t`, `who`, `do` and `hold`, it
 * may carry what its producer's value type declares (a web action's `text`, `key` or `path`), which
 * a label's name never holds: it rides along untyped, and the inspector shows it, field by field.
 */
export interface Action {
  t: number;
  who: string;
  do: string;
  hold?: number;
}

/** One subject a verb can name, as an action's `who` holds it, with what people call it. */
export interface Subject {
  who: string;
  title: string;
}

/** A recipe parameter that is a schedule, and what its value type allows. */
export interface ScheduleSpec {
  spec: ParameterSpec;
  type: ValueTypeSpec;
  verbs: string[];
  /** The subjects it names, or null when `who` is open (a web selector or text). */
  subjects: string[] | null;
  /**
   * A web producer's provider's verbs among `verbs`, from its catalog (entries of kind `verb`): each
   * the subjects of the catalog kind its `who` names (`select-part`: the sample's parts, `part:Battery`),
   * or null when it names none: its `who` is open, `page` unless it says otherwise. A verb not here
   * takes `subjects`.
   */
  verbSubjects?: Record<string, Subject[] | null>;
}

/** The catalog kind of a producer's own verbs (a web provider's): its entries' facts say the kind its `who` names, and its fields. */
export const VERB_KIND = "verb";

/** A catalog entry as an action's `who`: `kind:id`, as the producer's vocabulary words it (`part:Battery`), or its id when that says its kind already. */
export const whoOf = (entry: Pick<CatalogEntry, "kind" | "id">): string => (entry.id.startsWith(`${entry.kind}:`) ? entry.id : `${entry.kind}:${entry.id}`);

/** A provider's verb as its catalog says it: the kind its `who` names, if any, and its own fields. Null when `verb` isn't one of the provider's. */
export function providerVerb(verb: string, entries: readonly CatalogEntry[] | null | undefined): { who: string | null; fields: ParameterSpec[] } | null {
  const e = entries?.find((x) => x.kind === VERB_KIND && x.id === verb);
  if (!e) return null;
  const who = typeof e.facts.who === "string" && e.facts.who ? e.facts.who : null;
  return { who, fields: Array.isArray(e.facts.fields) ? (e.facts.fields as ParameterSpec[]) : [] };
}

/** The entries of the catalog kind a provider verb's `who` names; null when it isn't a provider verb, names no kind, or the catalog has none of it yet. */
export function whoEntries(verb: string, entries: readonly CatalogEntry[] | null | undefined): CatalogEntry[] | null {
  const kind = providerVerb(verb, entries)?.who;
  if (!kind) return null;
  const of = entries!.filter((e) => e.kind === kind);
  return of.length ? of : null;
}

/** The subjects an action of `verb` may name in schedule `s`, or null when open. */
export function subjectsFor(s: Pick<ScheduleSpec, "subjects" | "verbSubjects">, verb: string): string[] | null {
  const own = s.verbSubjects?.[verb];
  if (own === undefined) return s.subjects;
  return own?.map((x) => x.who) ?? null;
}

/**
 * The fields an action of a schedule's value type shows: an action of one of the provider's verbs,
 * its time, who, verb and length and the verb's own fields (the catalog says which), so
 * `select-part` doesn't offer `request-review`'s email or the house's drag path; any other action,
 * every field, as before.
 */
export function fieldsFor(type: ValueTypeSpec, verb: unknown, entries: readonly CatalogEntry[] | null | undefined): ParameterSpec[] {
  const own = typeof verb === "string" ? providerVerb(verb, entries) : null;
  if (!own) return type.fields;
  const names = new Set(["t", "who", "do", "hold", ...own.fields.map((f) => f.name)]);
  return type.fields.filter((f) => names.has(f.name));
}

/** A label read, or why it wasn't. */
export type LabelRead = { ok: true; name: string; action: Action } | { ok: false; name: string; why: string };

const optionsOf = (field: ParameterSpec | undefined): string[] | null => (field?.type.kind === "choice" ? field.type.options.map((o) => o.id) : null);

/** The value type a producer's camera track is a list of (HomeStudio#98): camera actions, not a schedule's. */
export const CAMERA_TYPE = "cameraAction";

/**
 * The parameters that are schedules: a list of a value type with the fields t, who and do. A camera
 * track (a list of `cameraAction`) isn't one: it has a lane of its own (`cameraSpecs`).
 */
export function scheduleSpecs(specs: readonly ParameterSpec[], valueTypes: readonly ValueTypeSpec[], entries?: readonly CatalogEntry[] | null): ScheduleSpec[] {
  return specs.flatMap((spec) => {
    if (spec.type.kind !== "values" || spec.type.name === CAMERA_TYPE) return [];
    const name = spec.type.name;
    const type = valueTypes.find((v) => v.name === name);
    const field = (n: string) => type?.fields.find((f) => f.name === n);
    if (!type || field("t")?.type.kind !== "number" || !field("who") || !field("do")) return [];
    const verbs = optionsOf(field("do")) ?? [];
    const verbSubjects = verbSubjectsOf(verbs, entries);
    return [{ spec, type, verbs, subjects: optionsOf(field("who")), ...(verbSubjects ? { verbSubjects } : {}) }];
  });
}

/** Of `verbs`, the provider's (the catalog's `verb` entries), each with the subjects its `who` kind names; undefined when none is. */
function verbSubjectsOf(verbs: readonly string[], entries: readonly CatalogEntry[] | null | undefined): Record<string, Subject[] | null> | undefined {
  const out: Record<string, Subject[] | null> = {};
  for (const verb of verbs) {
    const own = providerVerb(verb, entries);
    if (!own) continue;
    // A kind the catalog has nothing of yet (the sample isn't read) leaves its who open, as naming none does.
    const of = whoEntries(verb, entries);
    out[verb] = of ? of.map((e) => ({ who: whoOf(e), title: e.title })) : null;
  }
  return Object.keys(out).length ? out : undefined;
}

/**
 * A recipe's camera tracks filmed in the picture (HomeStudio#98): lists of the producer's `cameraAction`
 * value type, with the verbs it films (its `do`'s choices) and the subjects it names, or null when open.
 */
export function cameraSpecs(specs: readonly ParameterSpec[], valueTypes: readonly ValueTypeSpec[]): ScheduleSpec[] {
  return specs.flatMap((spec) => {
    if (spec.type.kind !== "values" || spec.type.name !== CAMERA_TYPE) return [];
    const type = valueTypes.find((v) => v.name === CAMERA_TYPE);
    const field = (n: string) => type?.fields.find((f) => f.name === n);
    if (!type || field("t")?.type.kind !== "number" || !field("do")) return [];
    return [{ spec, type, verbs: optionsOf(field("do")) ?? [], subjects: optionsOf(field("who")) }];
  });
}

/**
 * The schedules a page shows and edits: a take's shot (HomeStudio#86) plays one clip, which its `clip`
 * value names, so of a take's schedules (one per clip, named after it) only that clip's. With no clip
 * named, or none of that name, the page films the whole take and every schedule is its.
 */
export function clipSchedules(schedules: ScheduleSpec[], values: Record<string, unknown> | undefined): ScheduleSpec[] {
  const clip = values?.clip;
  if (typeof clip !== "string" || clip === "") return schedules;
  const own = schedules.filter((s) => s.spec.name === clip);
  return own.length ? own : schedules;
}

/**
 * The camera tracks a page shows and edits: a take's camera tracks are one per clip, named
 * `<clip>-camera` (the performance converter's, HomeStudio#99), so a take's shot keeps to its clip's.
 * With no clip named, or no track of that clip, every track is the page's.
 */
export function clipCameras(tracks: ScheduleSpec[], values: Record<string, unknown> | undefined): ScheduleSpec[] {
  const clip = values?.clip;
  if (typeof clip !== "string" || clip === "") return tracks;
  const own = tracks.filter((s) => s.spec.name === `${clip}-camera`);
  return own.length ? own : tracks;
}

/** The schedules of a take's other clips, by name: what a take's shot's page leaves out (`clipSchedules`). */
export function otherClips(specs: readonly ParameterSpec[], valueTypes: readonly ValueTypeSpec[], values: Record<string, unknown> | undefined): Set<string> {
  const all = scheduleSpecs(specs, valueTypes);
  const own = new Set(clipSchedules(all, values).map((s) => s.spec.name));
  return new Set(all.map((s) => s.spec.name).filter((n) => !own.has(n)));
}

/**
 * A label's name as an action's what and who: `do:who`, then optionally `/hold` (seconds) and `#n`,
 * which only keeps two labels' names apart (`jump:all#2`). `do` is what comes before the first `:`,
 * since a verb never holds one; `#n` and `/hold` are read only as a trailing `#<digits>` and a trailing
 * `/<number>`, so a web subject keeps its own `:`, `/` and `#` (`hold:#details/0.8` is `#details`).
 */
export function parseLabel(name: string): { do: string; who: string; hold?: number } | null {
  const colon = name.indexOf(":");
  if (colon <= 0) return null;
  const verb = name.slice(0, colon).trim();
  let rest = name.slice(colon + 1);
  const n = /#\d+$/.exec(rest);
  if (n && n.index > 0) rest = rest.slice(0, n.index);
  let hold: number | undefined;
  const h = /\/(\d+(?:\.\d+)?|\.\d+)$/.exec(rest);
  if (h && h.index > 0) {
    hold = Number(h[1]);
    rest = rest.slice(0, h.index);
  }
  const who = rest.trim();
  if (!verb || !who) return null;
  return hold === undefined ? { do: verb, who } : { do: verb, who, hold };
}

/** Seconds onto the clip's frames, to a millisecond. */
const onFrame = (sec: number, fps: number) => Math.round(Math.round(sec * fps) / fps * 1000) / 1000;

/** What an action carries past its time, who, verb and length. */
const payloadOf = (action: Action): Record<string, unknown> => {
  const { t: _t, who: _who, do: _do, hold: _hold, ...payload } = action as Action & Record<string, unknown>;
  return payload;
};

/**
 * A scene's labels as its case's schedule: each label `do:who` at its second of the scene, which is
 * `offset` more in the clip (where the scene starts in its footage), snapped to the clip's frames.
 * Labels past the scene's end, or naming a verb or subject the recipe doesn't take, are left, with
 * why. The actions are in order of their start. What the schedule's actions carried (`before`, a
 * typed text, a drag's path) stays with them: the nth label of a do:who, in time order, takes the
 * payload of the nth action of that do and who.
 */
export function scheduleFromLabels(
  labels: readonly { name: string; at: number }[],
  schedule: Pick<ScheduleSpec, "verbs" | "subjects" | "verbSubjects">,
  scene: { offset: number; seconds: number; fps: number; rate?: number },
  before: readonly Action[] = [],
): { actions: Action[]; read: LabelRead[] } {
  const carried = new Map<string, Record<string, unknown>[]>();
  for (const a of [...before].sort((x, y) => x.t - y.t)) carried.set(`${a.do}:${a.who}`, [...(carried.get(`${a.do}:${a.who}`) ?? []), payloadOf(a)]);
  const read: LabelRead[] = labels.map(({ name, at }) => {
    const parsed = parseLabel(name);
    if (!parsed) return { ok: false, name, why: "isn't do:who" };
    if (at < -1e-6 || at > scene.seconds + 1e-6) return { ok: false, name, why: "is outside the scene" };
    if (schedule.verbs.length > 0 && !schedule.verbs.includes(parsed.do)) return { ok: false, name, why: `${parsed.do} isn't one of ${schedule.verbs.join(", ")}` };
    const subjects = subjectsFor(schedule, parsed.do);
    if (subjects && !subjects.includes(parsed.who)) return { ok: false, name, why: `${parsed.who} isn't one of ${subjects.join(", ")}` };
    return { ok: true, name, action: { t: onFrame(at * (scene.rate ?? 1) + scene.offset, scene.fps), who: parsed.who, do: parsed.do, ...(parsed.hold !== undefined ? { hold: parsed.hold } : {}) } };
  });
  const actions = read.flatMap((r) => (r.ok ? [r.action] : [])).sort((a, b) => a.t - b.t);
  for (const a of actions) Object.assign(a, carried.get(`${a.do}:${a.who}`)?.shift());
  return { actions, read };
}

/** A case's value for a schedule parameter as actions; anything else as none. A camera track's `wide` has no who, and is kept. */
export function actionsOf(value: unknown): Action[] {
  if (!Array.isArray(value)) return [];
  return value.filter((a): a is Action => typeof a === "object" && a !== null && typeof (a as Action).t === "number" && typeof (a as Action).do === "string" && (typeof (a as Action).who === "string" || (a as Partial<Action>).who === undefined));
}

/** The schedule with action `index` moved to clip second `t` (at least 0, to a millisecond), in order of start again. */
export function withActionAt(actions: readonly Action[], index: number, t: number): Action[] {
  const moved = actions.map((a, i) => (i === index ? { ...a, t: Math.round(Math.max(0, t) * 1000) / 1000 } : a));
  return moved.sort((a, b) => a.t - b.t);
}
