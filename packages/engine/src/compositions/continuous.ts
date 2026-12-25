import type { Box, CompositionDetail } from "@homestudio/contract/api";
import { leavesOf } from "@homestudio/contract/scenes";
import { openComposition } from "@hyperframes/sdk";
import { runtimeScript } from "@homestudio/runtime/bundle";
import { DEFAULT_BLEND } from "./cues";
import type { CompositionFolders } from "./record";
import { r3 } from "./record";
import { footageOf, playOf } from "./retime";
import { HYPER } from "./project";
import { hostOf, sceneRel } from "./root";
import { programFile } from "../program-root";

/**
 * "Make tracks continuous" (scenes-blend 393, docs/adr/0009): an older composition's camera turned into the
 * ADR's keys, as one change. Every zoom becomes a key (`data-blend`), a Wide key is added where a zoom used
 * to ease out with nothing after it in its scene, a camera key's `data-move` (footage frames) becomes
 * `data-blend` (seconds of the composition), and a scene's first key that only repeats the view the scene
 * before ended on (`data-move="0" data-ease="none"` at the crop it ended on) is dropped.
 */

const WIDE: Box = { x: 0, y: 0, w: 1, h: 1 };

/**
 * Today's cue runtime in the composition (scenes-blend 397, 407). Blends, Wide keys and joints play only in it: a composition
 * made before them keeps its older script, which a render of its own shape never replaces. Safe for an unconverted one: a key
 * with no blend plays as it always has, and carries nothing over a cut (392).
 */
export async function freshRuntime(io: CompositionFolders, name: string): Promise<void> {
  const runtime = await runtimeScript(programFile("cues"));
  if ((await io.store.readText(io.rel(name, HYPER.cues))) !== runtime) await io.store.writeText(io.rel(name, HYPER.cues), runtime);
}

/**
 * `freshRuntime` before HyperFrames checks a composition's files, for one that has the cue runtime already. Its lint reads that
 * script beside each scene, and refuses in an older copy what today's no longer holds, which nobody editing the scene could put right.
 */
export async function freshOldRuntime(io: CompositionFolders, name: string): Promise<void> {
  if ((await io.store.readText(io.rel(name, HYPER.cues))) !== null) await freshRuntime(io, name);
}
const EPS = 0.0015;
const FRAME = 1 / 30;

const boxOf = (text: string | undefined): Box | null => {
  const n = (text ?? "").split(",").map(Number);
  return n.length === 4 && n.every(Number.isFinite) ? { x: n[0]!, y: n[1]!, w: n[2]!, h: n[3]! } : null;
};
const same = (a: Box, b: Box) => (["x", "y", "w", "h"] as const).every((k) => Math.abs(a[k] - b[k]) < 0.002);

/** A view the track ends a scene on: a box, or null when it can't be told from the markup (a key framing a target). */
type View = Box | null;

export function makeTracksContinuous(io: CompositionFolders, name: string): Promise<CompositionDetail> {
  return io.one(name, async () => {
    const record = await io.writable(name);
    let rest: View = WIDE; // the view the track carries into the next scene
    let previous: { width: number; height: number } | null = null;
    for (const { scene } of leavesOf(record.shots)) {
      const rel = await sceneRel(io, name, scene.slot);
      const doc = await openComposition((await io.store.readText(rel)) ?? "");
      const host = await hostOf(io, name, scene.slot);
      const rate = playOf(footageOf(doc, scene.slot)?.attributes).rate;
      // A card, another shape of picture or `data-carry="false"` starts wide; any other scene starts where the one before ended.
      const entering: View = host?.["data-carry"] === "false" || scene.authored || !previous || previous.width !== scene.width || previous.height !== scene.height ? WIDE : rest;
      const keys = doc
        .getElements()
        .filter((e) => e.attributes["data-cue"] === "zoom" && e.attributes["data-hidden"] === undefined)
        .map((e) => ({ el: e, a: e.attributes, start: Number(e.attributes["data-start"] ?? 0) || 0, duration: Number(e.attributes["data-duration"] ?? 0) || 0 }))
        .sort((p, q) => p.start - q.start);
      const isCamera = (k: (typeof keys)[number]) => k.a["data-camera"] !== undefined;
      const viewOf = (k: (typeof keys)[number] | undefined): View => {
        if (!k) return entering;
        if (!isCamera(k)) return k.a["data-blend"] === undefined ? WIDE : null; // a legacy zoom ends wide (a Wide key is added below); a key's own box depends on its target
        // A key framing a target (its crop a part of the target's box, two-new-shows 425) can't be told from the markup.
        return k.a["data-camera"] === "wide" ? WIDE : k.a["data-target"] ? null : boxOf(k.a["data-crop"]);
      };
      const end = viewOf(keys.at(-1));
      const first = keys[0];
      const hold = first && isCamera(first) && first.start <= FRAME && Number(first.a["data-move"]) === 0 && first.a["data-move"] !== "" && first.a["data-ease"] === "none" ? boxOf(first.a["data-crop"]) : null;
      const drop = hold && entering && same(hold, entering) ? first : undefined;
      // A scene whose keys begin after its start began wide: if the track arrives somewhere else, say Wide first so nothing changes.
      // (Only an old scene: a key with a blend is the ADR's, which carries. A scene with no key at all is left carrying: converted or not it reads the same, and `carry` false starts it wide.)
      const root = doc.getRootElements()[0];
      const taken = new Set(doc.getElements().map((e) => e.attributes.id).filter(Boolean));
      const freeId = (base: string) => {
        let id = base;
        for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
        taken.add(id);
        return id;
      };
      const wideHtml = (id: string, start: number, duration: number, blend: number) => `<div id="${id}" class="clip cue" data-cue="zoom" data-camera="wide" data-start="${r3(start)}" data-duration="${r3(duration)}" data-blend="${r3(blend)}"></div>`;
      if (keys.length > 0 && keys[0]!.a["data-blend"] === undefined && !keys.some((k) => k.start <= EPS) && !(entering && same(entering, WIDE))) doc.addElement(root?.id ?? null, 999, wideHtml(freeId(`${scene.slot}-wide-0`), 0, Math.max(FRAME, keys[0]!.start), 0));
      for (const [i, k] of keys.entries()) {
        if (k === drop) {
          doc.removeElement(k.el.id);
          continue;
        }
        if (k.a["data-blend"] !== undefined) continue;
        if (isCamera(k)) {
          const move = k.a["data-move"] !== undefined && k.a["data-move"] !== "" && Number.isFinite(Number(k.a["data-move"])) ? Number(k.a["data-move"]) : 12;
          doc.setAttribute(k.el.id, "data-blend", String(r3(move / 30 / rate)));
          if (k.a["data-move"] !== undefined) doc.setAttribute(k.el.id, "data-move", null);
          continue;
        }
        // A zoom: a key from now on. The last one in its scene used to ease out by itself, so it gets a Wide key where that began.
        const blend = r3(Math.min(DEFAULT_BLEND, k.duration / 2));
        doc.setAttribute(k.el.id, "data-blend", String(blend));
        if (i === keys.length - 1) {
          const at = Math.min(Math.max(k.start + FRAME, k.start + k.duration - blend), Math.max(k.start + FRAME, scene.seconds - FRAME));
          doc.setTiming(k.el.id, { duration: r3(Math.max(FRAME, at - k.start)) });
          doc.addElement(root?.id ?? null, 999, wideHtml(freeId(`${scene.slot}-wide`), at, Math.max(FRAME, scene.seconds - at), blend));
        }
      }
      await io.store.writeText(rel, doc.serialize());
      rest = end;
      previous = { width: scene.width, height: scene.height };
    }
    await freshRuntime(io, name);
    return io.editRead(name, `Composition: ${name}, tracks made continuous`);
  });
}
