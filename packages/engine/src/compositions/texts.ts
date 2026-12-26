import type { CueElementRef } from "@homestudio/contract/api";
import { piecesNamed, type TextClip, type TextPlan, textFrom, type TimelineText, tornTexts } from "@homestudio/contract/hand-edits";
import { openComposition } from "@hyperframes/sdk";
import { recordSpans } from "./audio";
import { cueElementOf, elementHtml, PIECE_OF } from "./cues";
import { type Look, lookAt } from "./look";
import { CompositionError, type CompositionFolders, type CompositionRecord } from "./record";
import { TRIMMED } from "./retime";
import { hostOf, sceneFile, sceneRel } from "./root";
import { everyLeaf } from "./tree";

/**
 * A composition's texts across its clips, for a change that moves them from one to another (editor-by-hand 840). Where they
 * go is `hand-edits.ts`'s to say (`planText`, `planCopy`, `tornTexts`); this reads what those need out of the clips' files
 * and writes their answer back into them.
 */

type Doc = Awaited<ReturnType<typeof openComposition>>;
type DocElement = ReturnType<Doc["getElements"]>[number];
type Place = Pick<TextClip, "slot" | "start" | "seconds" | "row">;

/** Every clip that plays something, of every row, and when. */
export function placesOf(record: CompositionRecord): Place[] {
  const spans = recordSpans(record);
  return everyLeaf(record).map(({ slot }) => ({ slot, ...spans.get(slot)! }));
}

const textsOf = (page: Look): TimelineText[] => page.getElements().flatMap((e) => cueElementOf(e) ?? []).map((cue) => textFrom(cue));
const cueIn = (doc: Doc, id: string): DocElement | undefined => doc.getElements().find((e) => e.attributes.id === id && e.attributes["data-cue"]);

/** A move of the camera, which stays on its clip. */
export const isCameraMove = (a: DocElement["attributes"]): boolean => a["data-cue"] === "zoom" && a["data-camera"] !== undefined;

export class Texts {
  private readonly opened = new Map<string, { rel: string; doc: Doc }>();

  private constructor(
    private readonly io: CompositionFolders,
    private readonly name: string,
    /** The clips with their texts, as this change has them so far. */
    readonly clips: (Place & { texts: TimelineText[] })[],
    private readonly made: ReadonlyMap<string, Doc>,
  ) {}

  /** The texts on the clips at `places`; `made` are clips the change makes, whose files it writes itself. */
  static async on(io: CompositionFolders, name: string, places: readonly Place[], made: ReadonlyMap<string, Doc> = new Map()): Promise<Texts> {
    const clips = [];
    for (const { slot, start, seconds, row } of places) {
      const page = made.get(slot) ?? (await lookAt((await io.store.readText(await sceneRel(io, name, slot))) ?? ""));
      clips.push({ slot, start, seconds, ...(row === undefined ? {} : { row }), texts: textsOf(page) });
    }
    return new Texts(io, name, clips, made);
  }

  /** A clip's file, opened for this change. */
  async open(slot: string): Promise<Doc> {
    const made = this.made.get(slot) ?? this.opened.get(slot)?.doc;
    if (made) return made;
    const host = await hostOf(this.io, this.name, slot);
    if (!host) throw new CompositionError(404, `"${this.name}" has no scene "${slot}".`);
    const rel = this.io.rel(this.name, sceneFile(slot, host));
    const doc = await openComposition((await this.io.store.readText(rel)) ?? "");
    this.opened.set(slot, { rel, doc });
    return doc;
  }

  async find({ slot, id }: CueElementRef): Promise<{ doc: Doc; el: DocElement }> {
    const doc = await this.open(slot);
    const el = cueIn(doc, id);
    if (!el) throw new CompositionError(404, `${slot} has no cue "${id}".`);
    return { doc, el };
  }

  /** A text put where `plan` says; a piece that isn't there yet is a copy of `el`, its HTML through `written`. */
  async put(plan: TextPlan, el: DocElement, written: (html: string) => string = (html) => html): Promise<void> {
    for (const { slot, id, start, duration, trimmedFrom, held } of plan.pieces) {
      const doc = await this.open(slot);
      const now = cueIn(doc, id);
      const says: Record<string, string | null> = {
        "data-trimmed-from": trimmedFrom === undefined ? null : String(trimmedFrom),
        [PIECE_OF]: plan.pieceOf ?? null,
        ...((now ?? el).attributes["data-hidden"] === TRIMMED ? { "data-hidden": null } : {}),
        ...(held.start ? {} : { "data-anchor": null }),
        ...(held.end ? {} : { "data-anchor-end": null }),
      };
      if (now) {
        for (const [k, v] of Object.entries(says)) doc.setAttribute(now.id, k, v);
        doc.setTiming(now.id, { start, duration });
      } else {
        const attributes = { ...el.attributes, ...says, id, "data-start": String(start), "data-duration": String(duration), "data-hf-id": null };
        const own = Object.fromEntries(Object.entries(attributes).flatMap(([k, v]) => (v === null ? [] : [[k, v]])));
        doc.addElement(doc.getRootElements()[0]?.id ?? null, 999, written(elementHtml(el, own)));
      }
      this.lookAgain(slot, doc);
    }
    await this.remove(plan.gone);
  }

  async remove(gone: readonly CueElementRef[]): Promise<void> {
    for (const ref of gone) {
      const { doc, el } = await this.find(ref);
      doc.removeElement(el.id);
      this.lookAgain(ref.slot, doc);
    }
  }

  async write(): Promise<void> {
    for (const { rel, doc } of this.opened.values()) await this.io.store.writeText(rel, doc.serialize());
  }

  private lookAgain(slot: string, doc: Doc): void {
    const clip = this.clips.find((c) => c.slot === slot);
    if (clip) clip.texts = textsOf(doc);
  }
}

/** Every piece of the texts named, whichever piece names each. A brought-in project's are as they are. */
export async function wholeTexts(io: CompositionFolders, name: string, asked: readonly CueElementRef[]): Promise<CueElementRef[]> {
  const record = await io.record(name);
  if (record.source || asked.length === 0) return [...asked];
  const more = piecesNamed((await Texts.on(io, name, placesOf(record))).clips, asked);
  return [...asked, ...more.filter((x) => !asked.some((y) => y.slot === x.slot && y.id === x.id))];
}

/** The pieces of a text that no longer touch made texts of their own, whatever change pulled them apart. Run as it settles. */
export async function partTexts(io: CompositionFolders, name: string): Promise<void> {
  const record = await io.record(name).catch(() => null);
  if (!record || record.source) return;
  const texts = await Texts.on(io, name, placesOf(record));
  const torn = tornTexts(texts.clips);
  for (const { slot, id, pieceOf } of torn) {
    const { doc, el } = await texts.find({ slot, id });
    doc.setAttribute(el.id, PIECE_OF, pieceOf ?? null);
  }
  if (torn.length) await texts.write();
}
