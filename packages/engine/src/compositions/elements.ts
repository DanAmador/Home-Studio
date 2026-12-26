import type { CameraAction } from "@homestudio/contract";
import type { CompositionDetail, Cue, CueElementCopy, CueElementEdit, CueElementRef, NewComposition, SetSceneJoint } from "@homestudio/contract/api";
import { findScene, isHolding, sceneOf } from "@homestudio/contract/scenes";
import { planCopy, textLength, wholeText } from "@homestudio/contract/hand-edits";
import { cameraCues, cameraProblem } from "@homestudio/runtime/camera-track";
import { openComposition } from "@hyperframes/sdk";
import { freshRuntime } from "./continuous";
import { cueAttributes, cueFormatAttributes, cueFormatProblem, cueHtml, DEFAULT_BLEND, jointProblem, cuesOf, elementHtml, FORMAT_ID, PIECE_OF, PROP_NAME } from "./cues";
import { formatId } from "./project";
import { CompositionError, type CompositionFolders, formatsOf, hashOf, playingOfRecord, r3 } from "./record";
import { footageOf, playOf, retimeCues } from "./retime";
import { hostIn, hostOf, sceneFile, sceneRel, syncHosts } from "./root";
import { clipIn, everySlot } from "./tree";
import { readScript } from "./script";
import { isCameraMove, placesOf, Texts, wholeTexts } from "./texts";

/**
 * A scene's cues and cue elements, edited in its file through the SDK: set, changed property by
 * property, copied and taken out, a format's own box and words, and a shot's marks copied in again.
 * What a cue is in HTML is `cues.ts`'s.
 */

/**
 * The scene a cue or camera edit is on, at any depth: a 404 when there's none, a 409 for a scene that
 * holds scenes (its cues and camera are its scenes': cues live in the files that play footage).
 */
async function leafSlot(io: CompositionFolders, name: string, slot: string): Promise<void> {
  const scene = findScene((await io.writable(name)).shots, slot)?.scene;
  if (!scene) throw new CompositionError(404, `"${name}" has no shot "${slot}".`);
  if (isHolding(scene)) throw new CompositionError(409, `"${slot}" holds scenes and has no cues of its own: put it on one of its scenes (${scene.scenes.map((s) => s.slot).join(", ")}).`);
}

/**
 * Adds a cue to a shot's slot, or replaces the one with its id. With `format` (issue #10), sets only
 * that format's own box and place for the words of the cue with its id, to `cue.formats[format]`: a
 * field left out gives the format the shared one back. Only a format other than the composition's
 * own: its own plays the shared values, which are the cut.
 */
export function setCue(io: CompositionFolders, name: string, slot: string, cue: Cue, format?: string): Promise<CompositionDetail> {
  return io.one(name, async () => {
    await leafSlot(io, name, slot);
    for (const [id, values] of Object.entries(cue.formats ?? {})) {
      const problem = FORMAT_ID.test(id) ? cueFormatProblem(values) : `"${id}" isn't a format: width x height reduced, like 16x9.`;
      if (problem) throw new CompositionError(400, problem);
    }
    if (format !== undefined) {
      const own = await io.ownSize(name);
      if (format === formatId(own.width, own.height)) throw new CompositionError(409, `${format} is "${name}"'s own shape: a cue's box and words there are its shared ones.`);
      if (!formatsOf(await io.record(name), own.width, own.height).some((f) => f.id === format)) throw new CompositionError(404, `"${name}" doesn't render in ${format}.`);
    }
    const problem = jointProblem({ blend: cue.blend, ease: cue.ease });
    if (problem) throw new CompositionError(400, problem);
    const rel = await sceneRel(io, name, slot);
    const doc = await openComposition((await io.store.readText(rel)) ?? "");
    const existing = doc.getElements().find((e) => e.attributes.id === cue.id);
    // A new zoom or wide is a key of the continuous camera, blending 0.4 s unless it says; a cue already there keeps what it said.
    if (!existing && (cue.kind === "zoom" || cue.kind === "wide") && cue.blend === undefined) cue = { ...cue, blend: DEFAULT_BLEND };
    if (format !== undefined) {
      if (!existing) throw new CompositionError(404, `${slot} has no cue "${cue.id}".`);
      for (const [k, v] of Object.entries(cueFormatAttributes(format, cue.formats?.[format]))) doc.setAttribute(existing.id, k, v);
      await io.store.writeText(rel, doc.serialize());
      return io.editRead(name, `Composition: ${name}, cue ${cue.id} for ${format}`);
    }
    if (existing) {
      // Timing is the SDK's own to set; the rest are the cue's attributes.
      const { "data-start": _start, "data-duration": _duration, ...rest } = cueAttributes(cue);
      for (const [k, v] of Object.entries(rest)) doc.setAttribute(existing.id, k, v);
      doc.setTiming(existing.id, { start: cue.start, duration: cue.duration });
      doc.setText(existing.id, cue.text);
    } else {
      const root = doc.getRootElements()[0];
      doc.addElement(root?.id ?? null, 999, cueHtml(cue));
    }
    await io.store.writeText(rel, doc.serialize());
    if (cue.blend !== undefined || cue.kind === "wide") await freshRuntime(io, name);
    return io.editRead(name, `Composition: ${name}, cue ${cue.id}`);
  });
}

/**
 * A scene's joint with the one before it, on its host: `blend`, `ease`, `carry` (false starts it wide) and `transition`.
 * A field given sets it, null takes it away, one left out stays. The scenes in `also` get the same, all in one change.
 * A host isn't a cue element, so `edit_cue_element` can't reach these.
 */
export function setSceneJoint(io: CompositionFolders, name: string, slot: string, joint: SetSceneJoint): Promise<CompositionDetail> {
  return io.one(name, async () => {
    const problem = jointProblem(joint);
    if (problem) throw new CompositionError(400, problem);
    const slots = [...new Set([slot, ...(joint.also ?? [])])];
    const find = async (one: string) => {
      const host = await hostIn(io, name, one);
      if (!host) throw new CompositionError(404, `"${name}" has no scene "${one}".`);
      return host;
    };
    // All of them are there before any is written.
    for (const one of slots) await find(one);
    for (const one of slots) {
      // Read again each time: the hosts may share a file.
      const host = await find(one);
      const set = (attr: string, v: string | null | undefined) => {
        if (v !== undefined) host.doc.setAttribute(host.id, attr, v);
      };
      set("data-blend", joint.blend === null ? null : joint.blend === undefined ? undefined : String(r3(joint.blend)));
      set("data-ease", joint.ease);
      set("data-carry", joint.carry === null || joint.carry === true ? null : joint.carry === false ? "false" : undefined);
      set("data-transition", joint.transition);
      await io.store.writeText(host.rel, host.doc.serialize());
    }
    // A transition overlaps the scene before by its blend: the hosts written again lay the tail out (scenes-blend 395).
    const record = await io.record(name);
    if (!record.source) await syncHosts(io, name, record);
    await freshRuntime(io, name);
    return io.editRead(name, `Composition: ${name}, ${slots.length > 1 ? `${slots.length} joints` : `${slot}'s joint`}`);
  });
}

/** A caption on an action lasts until the next action (or the scene's end), but never longer than this. */
const ACTION_CAPTION = { max: 4 };

/**
 * A caption on each action of a scene's footage (the Script's actions, in the producer's words: what the
 * action did, from the verb's title and its arguments), from the action's second to the next one's, written
 * as one change. A tutorial's per-action captions. Applied again it writes them anew: the captions it wrote
 * before (`<slot>-action-<n>`) are taken out first, and any other cue stays. Answers the scene's actions it
 * found none of with a 409.
 */
export function captionActions(io: CompositionFolders, name: string, slot: string): Promise<CompositionDetail> {
  return io.one(name, async () => {
    await leafSlot(io, name, slot);
    const scene = sceneOf((await io.read(name)).shotsInOrder, slot);
    const actions = (await readScript(io, name)).moments.filter((m) => m.slot === slot && m.kind === "action" && m.source.kind === "footage").sort((a, b) => a.at - b.at);
    if (!scene || actions.length === 0) throw new CompositionError(409, `"${slot}" has no actions to caption: its footage records none (a shot filmed from a recipe that names its actions has them), or a trim took them out.`);
    const rel = await sceneRel(io, name, slot);
    const doc = await openComposition((await io.store.readText(rel)) ?? "");
    const own = new RegExp(`^${slot.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}-action-\\d+$`);
    for (const el of doc.getElements()) if (own.test(el.attributes.id ?? "")) doc.removeElement(el.id);
    const root = doc.getRootElements()[0];
    actions.forEach((a, i) => {
      const start = r3(Math.max(0, a.at - scene.start));
      const next = i + 1 < actions.length ? actions[i + 1]!.at - scene.start : scene.seconds;
      const duration = r3(Math.min(scene.seconds - start, ACTION_CAPTION.max, next - start));
      if (duration <= 0) return;
      const cue: Cue = { id: `${slot}-action-${i + 1}`, kind: "caption", start, duration, text: a.text, target: null, crop: { x: 0, y: 0, w: 1, h: 1 }, pad: 0.25, textAt: "bottom", mark: null };
      doc.addElement(root?.id ?? null, 999, cueHtml(cue));
    });
    await io.store.writeText(rel, doc.serialize());
    return io.editRead(name, `Composition: ${name}, ${slot}'s actions captioned`);
  });
}

/**
 * A scene's camera track applied after (HomeStudio#98), set whole: its `data-camera` zoom cues taken
 * out and one written per action, each lasting until the next one or the scene's end. Refused whole,
 * changing nothing, when an action can't be applied after (a producer's own verb, a pose, no who to
 * frame, a size that isn't one, a time past the scene).
 */
export function setCamera(io: CompositionFolders, name: string, slot: string, actions: CameraAction[]): Promise<CompositionDetail> {
  return io.one(name, async () => {
    await writeCameraTrack(io, name, slot, actions);
    // Every key it writes has a blend (399).
    await freshRuntime(io, name);
    return io.editRead(name, `Composition: ${name}, ${slot}'s camera`);
  });
}

/** `setCamera`'s writing, inside the composition's queue, for a change that sets several scenes' tracks at once (413); the caller refreshes the runtime and keeps the change. */
export async function writeCameraTrack(io: CompositionFolders, name: string, slot: string, actions: CameraAction[]): Promise<void> {
  await leafSlot(io, name, slot);
  const scene = sceneOf((await io.read(name)).shotsInOrder, slot);
  const seconds = scene?.seconds ?? 0;
  for (const action of actions) {
    const problem = cameraProblem(action, seconds);
    if (problem) throw new CompositionError(400, problem);
  }
  const rel = await sceneRel(io, name, slot);
  const doc = await openComposition((await io.store.readText(rel)) ?? "");
  // A keyframe hidden (trimmed out of the scene's head, HomeStudio#102) is kept: letting the head out brings it back.
  // One anchored to a word (HomeStudio#106) keeps its anchor when it's set again at the same moment with the same verb.
  const anchored: { start: number; camera: string; anchor: string }[] = [];
  for (const el of doc.getElements()) {
    if (el.attributes["data-cue"] !== "zoom" || el.attributes["data-camera"] === undefined || el.attributes["data-hidden"] !== undefined) continue;
    if (el.attributes["data-anchor"]) anchored.push({ start: Number(el.attributes["data-start"]), camera: el.attributes["data-camera"]!, anchor: el.attributes["data-anchor"]! });
    doc.removeElement(el.id);
  }
  const root = doc.getRootElements()[0];
  const taken = new Set(doc.getElements().map((e) => e.attributes.id).filter(Boolean));
  for (const cue of cameraCues(slot, actions, seconds, scene?.rate)) {
    let id = cue.id;
    for (let n = 2; taken.has(id); n++) id = `${cue.id}-${n}`;
    taken.add(id);
    const held = anchored.find((a) => Math.abs(a.start - cue.start) < 0.0015 && a.camera === cue.attributes["data-camera"]);
    const attrs: [string, string][] = [["id", id], ["class", "clip cue"], ["data-cue", "zoom"], ["data-start", String(cue.start)], ["data-duration", String(cue.duration)], ...Object.entries(cue.attributes).filter(([k]) => k !== "data-cue"), ...(held ? [["data-anchor", held.anchor] as [string, string]] : [])];
    doc.addElement(root?.id ?? null, 999, `<div ${attrs.map(([k, v]) => `${k}="${v.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;")}"`).join(" ")}></div>`);
  }
  await io.store.writeText(rel, doc.serialize());
}

export function removeCue(io: CompositionFolders, name: string, slot: string, id: string): Promise<CompositionDetail> {
  return io.one(name, async () => {
    await leafSlot(io, name, slot);
    await removeElementsIn(io, name, await wholeTexts(io, name, [{ slot, id }]));
    return io.editRead(name, `Composition: ${name}, cue ${id} removed`);
  });
}

/**
 * One cue element changed in place, property by property, whatever its kind: its timing, its kind,
 * its `data-*` attributes and the words of its parts. Brought-in compositions too: the store's copy
 * is HomeStudio's to edit, and the producer's own project is never touched.
 */
export function editElement(io: CompositionFolders, name: string, edit: CueElementEdit): Promise<CompositionDetail> {
  return io.one(name, async () => {
    const { doc, rel, el } = await cueElement(io, name, edit.slot, edit.id);
    const look = { kind: edit.kind, props: edit.props, words: edit.words };
    applyLook(doc, el, edit.id, look);
    if (edit.start !== undefined || edit.duration !== undefined) {
      if ((edit.start !== undefined && !(edit.start >= 0)) || (edit.duration !== undefined && !(edit.duration > 0))) throw new CompositionError(400, "A cue starts at 0 or later and lasts longer than 0.");
      unanchorMoved(doc, el, edit.start, edit.duration);
      doc.setTiming(el.id, { ...(edit.start !== undefined ? { start: r3(edit.start) } : {}), ...(edit.duration !== undefined ? { duration: r3(edit.duration) } : {}) });
    }
    await io.store.writeText(rel, doc.serialize());
    // The other pieces of a cue a split ran through take the same words, kind and look (never its timing: each piece keeps its own side of the cut).
    const group = el.attributes[PIECE_OF];
    if (group && (look.kind !== undefined || look.props || look.words)) {
      const record = await io.record(name);
      for (const slot of everySlot(record)) {
        const sceneRelNow = await sceneRel(io, name, slot);
        const text = await io.store.readText(sceneRelNow);
        if (text === null || !text.includes(PIECE_OF)) continue;
        const scene = { rel: sceneRelNow, doc: await openComposition(text) };
        const pieces = scene.doc.getElements().filter((e) => e.attributes[PIECE_OF] === group && !(scene.rel === rel && e.id === el.id));
        if (pieces.length === 0) continue;
        for (const piece of pieces) applyLook(scene.doc, piece, piece.attributes.id ?? piece.id, look);
        await io.store.writeText(scene.rel, scene.doc.serialize());
      }
    }
    if (edit.props?.blend != null) await freshRuntime(io, name);
    return io.editRead(name, `Composition: ${name}, cue ${edit.id}`);
  });
}

/** A cue's kind, properties and words as `edit` says them: what every piece of a split cue shares. */
function applyLook(doc: Doc, el: DocElement, id: string, edit: Pick<CueElementEdit, "kind" | "props" | "words">): void {
  if (edit.kind !== undefined) {
    if (!PROP_NAME.test(edit.kind)) throw new CompositionError(400, `"${edit.kind}" can't be a cue's kind: lowercase words and dashes.`);
    doc.setAttribute(el.id, "data-cue", edit.kind);
  }
  for (const [prop, value] of Object.entries(edit.props ?? {})) {
    if (!PROP_NAME.test(prop) || prop === "cue" || prop === "start" || prop === "duration" || `data-${prop}` === PIECE_OF) throw new CompositionError(400, `"${prop}" isn't a property a cue can set: lowercase words and dashes, not its kind or timing.`);
    if (prop === "anchor" || prop === "anchor-end") throw new CompositionError(400, `A cue's ${prop} holds it to a word: set it through the anchors route (PUT …/anchors) or set_anchor.`);
    if ((prop === "blend" || prop === "ease") && value !== null) {
      const problem = jointProblem({ [prop]: prop === "blend" ? Number(value) : value });
      if (problem || (prop === "blend" && value.trim() === "")) throw new CompositionError(400, problem ?? "blend is seconds of the composition, 0 to 30.");
    }
    doc.setAttribute(el.id, `data-${prop}`, value);
  }
  for (const words of edit.words ?? []) {
    const now = doc.getElements().find((e) => e.id === el.id) ?? el;
    const target = words.part === null ? now : now.children.find((c) => (c.classNames[0] ?? c.tag) === words.part);
    if (target) doc.setText(target.id, words.text);
    else if (words.part !== null && PART.test(words.part)) addPart(doc, now, words.part, words.text);
    else throw new CompositionError(404, `${id} has no part "${words.part}".`);
  }
}

/**
 * A cue whose start or end is set by hand lets go of the word it was held to there (HomeStudio#106):
 * the hand wins, where a settled anchor would put it straight back. Less than half a frame isn't a
 * move: a timeline sends whole frames, and a word's edge seldom falls on one.
 */
export function unanchorMoved(doc: Doc, el: DocElement, start: number | undefined, duration: number | undefined): void {
  const a = el.attributes;
  const was = { start: Number(a["data-start"] ?? 0), end: Number(a["data-start"] ?? 0) + Number(a["data-duration"] ?? 0) };
  const now = { start: start ?? was.start, end: (start ?? was.start) + (duration ?? Number(a["data-duration"] ?? 0)) };
  const moved = (p: number, q: number) => Math.abs(p - q) >= 1 / 60;
  if (a["data-anchor"] && moved(now.start, was.start)) doc.setAttribute(el.id, "data-anchor", null);
  if (a["data-anchor-end"] && moved(now.end, was.end)) doc.setAttribute(el.id, "data-anchor-end", null);
}

/** A word part's name, as its class: lowercase words and dashes. */
const PART = /^[a-z][a-z0-9-]*$/;

type Doc = Awaited<ReturnType<typeof openComposition>>;
type DocElement = ReturnType<Doc["getElements"]>[number];

/**
 * A word part a cue hasn't got yet, added: a `kicker` leads its words, any other part follows them.
 * A cue whose words were its own text, with no parts, keeps them as its `line` part.
 */
function addPart(doc: Doc, el: DocElement, part: string, text: string): void {
  const span = (cls: string, words: string) => `<span class="${cls}">${escapeText(words)}</span>`;
  const parts = el.children.filter((c) => (c.text ?? "").trim() !== "");
  if (parts.length === 0) {
    const own = (el.text ?? "").trim();
    doc.setText(el.id, "");
    if (own) doc.addElement(el.id, 0, span("line", own));
  }
  doc.addElement(el.id, part === "kicker" ? 0 : 999, span(part, text));
}

const escapeText = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * A cue element copied beside itself under a new id, at `start` or its own: how a brought-in project gets one more of its own
 * kinds. A text is copied whole, whichever piece of it is named, to the clip that plays at `start` and on over the cuts after.
 */
export function copyElement(io: CompositionFolders, name: string, copy: CueElementCopy): Promise<CompositionDetail> {
  return io.one(name, async () => {
    const { doc, rel, el } = await cueElement(io, name, copy.slot, copy.id);
    const record = await io.record(name);
    if (!record.source && !isCameraMove(el.attributes)) {
      const texts = await Texts.on(io, name, placesOf(record));
      const first = wholeText(texts.clips, copy)!.pieces[0]!;
      const start = copy.start === undefined ? first.from : texts.clips.find((c) => c.slot === copy.slot)!.start + copy.start;
      const plan = planCopy(texts.clips, copy, { start, seconds: textLength(texts.clips, copy), row: first.row });
      await texts.put(plan, el);
      await texts.write();
      return io.editRead(name, `Composition: ${name}, cue ${plan.pieces[0]!.id} copied from ${copy.id}`);
    }
    const ids = new Set(doc.getElements().map((e) => e.attributes.id).filter(Boolean));
    let n = 2;
    while (ids.has(`${copy.id}-${n}`)) n += 1;
    const id = `${copy.id}-${n}`;
    const attributes: Record<string, string> = { ...el.attributes, id };
    // A copy is a cue of its own, not another piece of a split one.
    delete attributes[PIECE_OF];
    if (copy.start !== undefined) attributes["data-start"] = String(r3(Math.max(0, copy.start)));
    const parent = doc.getElements().find((e) => e.children.some((c) => c.id === el.id));
    const at = parent ? parent.children.findIndex((c) => c.id === el.id) + 1 : 999;
    doc.addElement(parent?.id ?? doc.getRootElements()[0]?.id ?? null, at, elementHtml(el, attributes));
    await io.store.writeText(rel, doc.serialize());
    return io.editRead(name, `Composition: ${name}, cue ${id} copied from ${copy.id}`);
  });
}

/**
 * Cue elements taken out, whatever their kind, left for the change it is part of to commit: each is found before
 * any file is written.
 */
export async function removeElementsIn(io: CompositionFolders, name: string, elements: readonly CueElementRef[]): Promise<void> {
  const docs = new Map<string, Doc>();
  const taken = new Set<string>();
  for (const { slot, id } of elements) {
    const key = JSON.stringify([slot, id]);
    if (taken.has(key)) continue;
    taken.add(key);
    const found = await cueElement(io, name, slot, id);
    const doc = docs.get(found.rel) ?? found.doc;
    docs.set(found.rel, doc);
    // Found again in the opened file the others come out of too: the SDK's own ids are each opening's.
    doc.removeElement(doc.getElements().find((e) => e.attributes.id === id && e.attributes["data-cue"])!.id);
  }
  for (const [rel, doc] of docs) await io.store.writeText(rel, doc.serialize());
}

/** A slot's scene opened, and the cue element with `id` in it. */
export async function cueElement(io: CompositionFolders, name: string, slot: string, id: string) {
  const record = await io.record(name);
  // A brought-in project's scene is any its index.html hosts now, in the file its host loads.
  const host = await hostOf(io, name, slot);
  if (record.source ? !host : !clipIn(record, slot)) throw new CompositionError(404, `"${name}" has no shot "${slot}".`);
  const rel = io.rel(name, sceneFile(slot, host));
  const doc = await openComposition((await io.store.readText(rel)) ?? "");
  const el = doc.getElements().find((e) => e.attributes.id === id && e.attributes["data-cue"]);
  if (!el) throw new CompositionError(404, `${slot} has no cue "${id}".`);
  return { doc, rel, el };
}

/** Copies a shot's current marks in again over the cues copied from them before; cues added by hand stay. */
export function refreshMarks(io: CompositionFolders, name: string, slot: string, spans?: NewComposition["spans"]): Promise<CompositionDetail> {
  return io.one(name, async () => {
    const record = await io.writable(name);
    const s = findScene(record.shots, slot)?.scene;
    if (!s) throw new CompositionError(404, `"${name}" has no shot "${slot}".`);
    if (isHolding(s)) throw new CompositionError(409, `"${slot}" holds scenes and has no marks of its own: copy them into one of its scenes.`);
    const playing = playingOfRecord(s);
    const rel = await sceneRel(io, name, slot);
    const doc = await openComposition((await io.store.readText(rel)) ?? "");
    for (const el of doc.getElements()) if (el.attributes["data-mark"]) doc.removeElement(el.id);
    const marks = await io.files.marks(playing.producer, playing.shot);
    const root = doc.getRootElements()[0];
    const before = new Set(doc.getElements().map((e) => e.attributes.id));
    for (const html of cuesOf(marks, slot, s.fps, spans?.[`${playing.producer}/${playing.shot}`])) doc.addElement(root?.id ?? null, 999, html);
    // A mark is pinned to its shot's footage: a scene trimmed or played at a speed (HomeStudio#102) has it on the same moment.
    const play = playOf(footageOf(doc, slot)?.attributes);
    const added = new Set(doc.getElements().map((e) => e.attributes.id ?? "").filter((id) => id && !before.has(id)));
    if (play.head !== 0 || play.rate !== 1) retimeCues(doc, (t) => (t - play.head) / play.rate, 1 / play.rate, added);
    s.marksHash = hashOf(marks);
    await io.store.writeText(rel, doc.serialize());
    await io.writeRecord(name, record);
    return io.editRead(name, `Composition: ${name}, ${slot}'s marks again`);
  });
}
