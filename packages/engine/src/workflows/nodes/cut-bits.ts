import type { At, Inputs, Ref, StepDef } from "../nodes";
import type { CutRangeAnswer, CutUnit } from "@homestudio/contract/api";
import { type StackTimeline, stackReach, stackReference } from "../../cut-bits";


import { one, port, r3, recordingSource, schema, text } from "./shared";

/** `<recording's or source's file name>-<group>-<segment id>`: what a unit is called when its segment has no title. */
const shortName = (bit: Ref): string => {
  const group = text(bit.data?.group);
  const file = String(bit.data?.recording ?? bit.data?.source ?? "").split("/").pop()!.replace(/\.[^.]*$/, "");
  return [file, group?.toLowerCase() === "unknown" ? undefined : group, bit.id].filter((p) => p !== undefined).join("-").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
};

/** A cut's name: its unit's group (who is on) and its segment's title, `Juni · The dentist`, so the Cuts lane and Exports read by who is on. */
const cutName = (bit: Ref): string => {
  const group = text(bit.data?.group);
  const title = text(bit.data?.title);
  if (!title) return shortName(bit);
  return [group?.toLowerCase() === "unknown" ? undefined : group, title].filter((p) => p !== undefined).join(" · ").slice(0, 200);
};

/**
 * What a cut holds (gig-stress-test 330 R2), from the picked bit's data: why it was picked, its marks, score and group, each as the
 * step that picked it named it (nothing here knows what a mark is called). Undefined for a bit no step picked.
 */
const unitOf = (bit: Ref): CutUnit | undefined => {
  const d = bit.data ?? {};
  const marks = (Array.isArray(d.marks) ? d.marks : []).filter((m): m is CutUnit["marks"][number] => typeof m?.name === "string" && Number.isFinite(m?.at)).map((m) => ({ name: m.name, at: m.at, ...(typeof m.word === "string" ? { word: m.word } : {}) }));
  const reason = text(d.reason)?.slice(0, 500);
  const group = text(d.group);
  if (reason === undefined && marks.length === 0 && typeof d.score !== "number" && group === undefined) return undefined;
  return { ...(reason !== undefined ? { reason } : {}), marks, ...(typeof d.score === "number" ? { score: d.score } : {}), ...(group !== undefined ? { group } : {}) };
};

/** The shortest range worth marking: one frame at 30 fps. */
const FRAME = 1 / 30;

const MARK_CUTS_VERSION = "2.3.0";

/** What a Mark cuts item noted (`args`) and made (`before`), by the item's inputs. */
const marking = new WeakMap<Inputs, { at?: At; made?: Inputs }>();

/**
 * Mark cuts (gig-stress-test 349, T12), under cut-bits' id so saved workflows still load: a picked unit marked as a named range of its
 * source composition through `add_cut`, nothing cut or copied. A run marks its cut in place of the untouched ones its workflow's earlier
 * runs marked (T13): no `-2` copies.
 */
const cutBits: StepDef = {
  id: "mark-cuts",
  name: "Mark cuts",
  summary: "Marks each picked moment as a named cut.",
  stage: "find",
  shows: "cuts",
  version: MARK_CUTS_VERSION,
  about:
    "Marks each picked moment as a named cut. Marks a picked unit as a cut: a named range of its source composition, nothing cut or copied. The source is the stack it is given (a take's cameras, recorders and lapels from Stack; the unit's seconds are its reference recording's), else the unit's recording wrapped whole into one composition, made once and found again on every run. " +
    "The range runs from the unit's from to its to in the source's seconds, clipped to what the source plays, named for who is on and the segment's title, and holds why it was picked, its marks, score and group, and the run's item that marked it. " +
    "A run of the same workflow again replaces the ranges its earlier runs marked that are still proposed and that no one touched, keeps the rest (approved, rejected, edited, made a composition) and marks no second one of a unit it kept: that one comes out on `kept`, and nothing below runs for it. A cut becomes a composition of its own only on demand (Make it a composition).",
  takes: [port("bit", "bit", "The unit to mark."), { ...port("composition", "composition", "The source: a stack from Stack, `data.recording` the reference the unit's seconds are of. Left out, the unit's recording wrapped whole is."), optional: true }],
  makes: [
    port("cut", "cut", "The range it marked, `data` its source, name, from and to in the source's seconds, the pick's `start` (where Start at the hook starts it) and the earlier runs' ranges it `replaced`."),
    port("kept", "cut", "The range of the same unit an earlier run marked that someone touched since, kept as it is: made in place of `cut`, so nothing below runs for it."),
  ],
  params: schema({}),
  lane: "instant",
  tool: "add_cut",
  cache: false,
  family: "make",
  // Its work is `before`'s: the source is read (and a recording's made once) before the range is known.
  args: (inputs, _params, at) => {
    const bit = one(inputs, "bit");
    const { from, to } = bit.data ?? {};
    if (typeof from !== "number" || typeof to !== "number" || !(to > from)) throw new Error("The bit has no range to mark.");
    const recording = text(bit.data?.recording);
    const bitSource = text(bit.data?.source);
    if (!recording && !bitSource) throw new Error("The bit names neither a recording nor a source composition.");
    if (inputs.composition) {
      const comp = one(inputs, "composition");
      if (!recording && bitSource && comp.id !== bitSource) throw new Error(`The bit is of "${bitSource}", not "${comp.id}".`);
      const reference = comp.data?.recording;
      // A composition sent as a run input carries no `data`: `before` then reads the reference from its timeline.
      if (recording && typeof reference === "string" && recording !== reference) throw new Error(`The bit is of ${recording}, and the composition's reference is ${reference}.`);
    }
    marking.set(inputs, at ? { at } : {});
    return null;
  },
  before: async (inputs, _params, call) => {
    const m = marking.get(inputs) ?? {};
    const bit = one(inputs, "bit");
    const recording = text(bit.data?.recording);
    const bitSource = text(bit.data?.source);
    let source: string;
    let from: number;
    let to: number;
    let own: (t: number) => number;
    if (!recording && bitSource) {
      // A bit from a composition's own lines already carries its source and composition seconds: no recordingSource or stackReach.
      source = inputs.composition ? one(inputs, "composition").id : bitSource;
      from = r3(bit.data!.from as number);
      to = r3(bit.data!.to as number);
      if (to - from < FRAME) throw new Error(`The bit (${from} to ${to} s of "${source}") is shorter than a frame.`);
      own = (t: number) => r3(t);
    } else {
      const rec = recording ?? "";
      let tl: StackTimeline;
      if (inputs.composition) {
        source = one(inputs, "composition").id;
        tl = (await call("timeline", { name: source })) as StackTimeline;
        const reference = one(inputs, "composition").data?.recording ?? stackReference(tl, source);
        if (reference !== rec) throw new Error(`The bit is of ${rec}, and the composition's reference is ${String(reference)}.`);
      } else ({ name: source, tl } = await recordingSource(rec, call));
      // The source's seconds are the reference's less `shift`.
      const { shift, first, end } = stackReach(tl, source, rec);
      const want = { from: bit.data!.from as number, to: bit.data!.to as number };
      from = r3(Math.max(want.from, first) - shift);
      to = r3(Math.min(want.to, end) - shift);
      if (to - from < FRAME) throw new Error(`The unit (${want.from} to ${want.to} s of ${rec}) is outside what "${source}" plays of it (${r3(first)} to ${r3(end)} s).`);
      own = (t: number) => r3(t - shift);
    }
    const unit = unitOf(bit);
    const asked = typeof bit.data?.start === "number" ? own(bit.data.start) : undefined;
    const start = asked !== undefined && asked > from && asked < to ? asked : undefined;
    const by = m.at ? { run: m.at.run, item: m.at.item, node: `mark-cuts@${MARK_CUTS_VERSION}`, ...(m.at.workflow ? { workflow: m.at.workflow } : {}) } : {};
    const answer = (await call("add_cut", { name: source, title: cutName(bit), from, to, ...(unit ? { unit: { ...unit, marks: unit.marks.map((k) => ({ ...k, at: own(k.at) })) } } : {}), ...by })) as CutRangeAnswer;
    const range = answer.range!;
    const file = text(bit.data?.file);
    const pins = bit.data?.pins;
    const value: Ref = {
      kind: "cut",
      id: range.id,
      data: {
        source,
        name: range.name,
        ...(recording ? { recording } : {}),
        ...(file ? { file } : {}),
        ...(pins ? { pins } : {}),
        ...(answer.kept ? (range.start !== undefined ? { start: range.start } : {}) : start !== undefined ? { start } : {}),
        ...(answer.replaced?.length ? { replaced: answer.replaced } : {}),
        // A try's cut (581) is on the run only: its range is here, since its source's cuts don't have it.
        ...("try" in range ? { try: true, from: range.from, to: range.to } : {}),
      },
    };
    m.made = answer.kept ? { kept: value } : { cut: value };
    marking.set(inputs, m);
  },
  outputs: (_answer, inputs) => marking.get(inputs)?.made ?? {},
};

/** The old name of Mark cuts, hidden: saved workflows that name it plan and run as they did. */
const cutBitsOld: StepDef = { ...cutBits, id: "cut-bits", hidden: true, about: "Marks each picked moment as a named cut. The old name of Mark cuts, for saved workflows that name it; use Mark cuts in a new workflow." };

export default cutBits;
export { cutBitsOld };
