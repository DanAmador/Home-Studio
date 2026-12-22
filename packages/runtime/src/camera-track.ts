import type { CameraAction, ValueTypeSpec } from "@homestudio/contract";
import { fillOf, SHOT_SIZES } from "./camera";

/**
 * A scene's camera track applied after (HomeStudio#98): camera actions as the composition's zoom
 * cues, one `data-camera` zoom per action, each lasting until the next one or the scene's end, and
 * back. The cue runtime plays them as keyframes (`camera.ts`), re-fitting each shot size to every
 * format's shape. Shared by the engine, which writes them, and the studio's Camera lane. Pure.
 */

/** The verbs every producer's camera track has; any other is a producer's own, filmed in the picture. */
export const CAMERA_VERBS = ["frame", "wide"] as const;

/** A camera action's words, as a shot's `camera` events and the studio say them: "frame Details, close". `name` is how the app names its subject. */
export function cameraWords(action: Pick<CameraAction, "do" | "who" | "size" | "shows">, name?: string | null): string {
  // A fixed framing (a crop without a who) is named by whom it shows (435).
  const named = action.who || action.shows;
  const who = named ? ` ${name || named}` : "";
  const size = action.size !== undefined && action.size !== null ? `, ${action.size}` : "";
  return `${action.do}${who}${size}`;
}

/** The camera track a composition's Camera lane edits, as the inspector shows its fields. */
export const CAMERA_ACTION: ValueTypeSpec = {
  name: "cameraAction",
  title: "Camera action",
  about: "Frame a subject at a shot size, or go wide, moving there over some frames with an ease; it holds until the next one.",
  fields: [
    { name: "t", title: "At", type: { kind: "number", min: 0 } },
    { name: "do", title: "Do", type: { kind: "choice", options: CAMERA_VERBS.map((id) => ({ id, label: id })) } },
    { name: "who", title: "Frames", about: "A region, regions joined with +, or all.", type: { kind: "text" } },
    { name: "size", title: "Shot size", about: `wide ${SHOT_SIZES.wide}, medium ${SHOT_SIZES.medium}, close ${SHOT_SIZES.close}, or any share of the frame.`, type: { kind: "text" } },
    { name: "blend", title: "Blend", about: "Seconds it takes to get there: 0.4 when unsaid, 0 at once.", type: { kind: "number", min: 0, max: 30 } },
    { name: "move", title: "Move", about: "Deprecated, use blend: frames of the footage it takes to get there.", type: { kind: "integer", min: 0 } },
    { name: "ease", title: "Ease", about: "A GSAP ease's name.", type: { kind: "text" } },
    { name: "follow", title: "Follow", about: "Follows its subject as it moves; off holds still.", type: { kind: "boolean" } },
    { name: "blur", title: "Blur", about: "A whip pan: the move smears across, sharp where it starts and lands.", type: { kind: "boolean" } },
  ],
};

const r3 = (n: number) => Math.round(n * 1000) / 1000;

/** Seconds a camera key blends over when it says neither `blend` nor `move`. */
export const CAMERA_BLEND = 0.4;

/** A key's blend in seconds of the composition: its `blend`, else its deprecated `move` (footage frames) at the scene's `rate`, else the default. */
export const cameraBlend = (a: Pick<CameraAction, "blend" | "move">, rate = 1): number => (a.blend !== undefined ? r3(a.blend) : a.move !== undefined ? r3(a.move / 30 / (rate > 0 ? rate : 1)) : CAMERA_BLEND);

/** A crop that is a part of its box: x, y, w, h shares, w and h over 0, inside 0..1. */
const cropOk = (c: unknown): c is NonNullable<CameraAction["crop"]> => {
  const b = c as Record<string, unknown> | null;
  if (!b || typeof b !== "object") return false;
  const [x, y, w, h] = [b.x, b.y, b.w, b.h];
  if (![x, y, w, h].every((n) => typeof n === "number" && Number.isFinite(n))) return false;
  const [X, Y, W, H] = [x, y, w, h] as number[];
  return X! >= 0 && Y! >= 0 && W! > 0 && H! > 0 && X! + W! <= 1 + 1e-6 && Y! + H! <= 1 + 1e-6;
};

/** Why an action can't be applied after in a scene `seconds` long, or null when it can. */
export function cameraProblem(action: CameraAction, seconds: number): string | null {
  if (!action || typeof action !== "object") return "A camera action is an object: t, do, who, size, move, ease, follow.";
  if (!(typeof action.t === "number" && action.t >= 0)) return "A camera action's t is a second of the scene, 0 or later.";
  if (action.t > seconds + 1e-6) return `A camera action at ${action.t} s is past the scene's end (${seconds} s).`;
  if (action.do !== "frame" && action.do !== "wide") return `"${action.do}" can only be filmed in the picture: a camera track applied after does frame or wide.`;
  if (action.pose !== undefined) return "A pose can only be filmed in the picture.";
  // Without a who, its crop is a fixed part of the picture (shares of it), which the runtime frames as it is (433).
  if (action.do === "frame" && !(typeof action.who === "string" && action.who.trim() !== "") && action.crop === undefined) return "frame needs a who: a region, regions joined with +, or all; or a crop, a fixed part of the picture.";
  if (action.size !== undefined && fillOf(action.size) === null) return "size is wide, medium, close, or a share of the frame over 0 and up to 1.";
  if (action.crop !== undefined && !cropOk(action.crop)) return "crop is the part of who's box it frames: x, y, w and h, shares of that box from 0 to 1, inside it.";
  if (action.crop !== undefined && action.do !== "frame") return "crop is a part of who's box: only frame has one.";
  if (action.move !== undefined && !(Number.isInteger(action.move) && action.move >= 0)) return "move is a whole number of frames, 0 or more.";
  if (action.blend !== undefined && !(typeof action.blend === "number" && action.blend >= 0 && action.blend <= 30)) return "blend is seconds of the composition, 0 to 30.";
  if (action.ease !== undefined && typeof action.ease !== "string") return "ease is a GSAP ease's name.";
  if (action.follow !== undefined && typeof action.follow !== "boolean") return "follow is true or false.";
  if (action.blur !== undefined && typeof action.blur !== "boolean") return "blur is true or false.";
  if (action.shows !== undefined && typeof action.shows !== "string") return "shows is whom a fixed framing shows: regions joined with +.";
  return null;
}

/** One action's zoom cue: its id, its span in seconds of the scene, and its attributes past its timing. */
export interface CameraCue {
  id: string;
  start: number;
  duration: number;
  attributes: Record<string, string>;
}

/** The track as zoom cues, in order of their start: each lasts until the next one, the last until the scene's end (`seconds`). */
export function cameraCues(slot: string, actions: readonly CameraAction[], seconds: number, rate = 1): CameraCue[] {
  const sorted = [...actions].sort((a, b) => a.t - b.t);
  return sorted.map((a, i) => {
    const end = i + 1 < sorted.length ? sorted[i + 1]!.t : Math.max(seconds, a.t);
    const attributes: Record<string, string> = { "data-cue": "zoom", "data-camera": a.do };
    if (a.do === "frame" && a.who) attributes["data-target"] = a.who;
    if (a.do === "frame" && a.shows) attributes["data-shows"] = a.shows;
    if (a.size !== undefined) attributes["data-size"] = String(a.size);
    if (a.do === "frame" && a.crop) attributes["data-crop"] = [a.crop.x, a.crop.y, a.crop.w, a.crop.h].map(r3).join(",");
    attributes["data-blend"] = String(cameraBlend(a, rate));
    if (a.ease) attributes["data-ease"] = a.ease;
    if (a.follow === false) attributes["data-hold"] = "";
    if (a.blur) attributes["data-blur"] = "";
    // A cue lasts at least a frame, or HyperFrames drops it.
    return { id: `${slot}-camera-${i + 1}`, start: r3(a.t), duration: r3(Math.max(1 / 30, end - a.t)), attributes };
  });
}

/** What `cameraTrackOf` reads of a cue element: its kind, start and `data-*` props by name without `data-`. */
export interface CueLike {
  kind: string;
  start: number;
  props: Record<string, string>;
}

/** A scene's camera track, read from its `data-camera` zoom cues, in order of their start. */
export function cameraTrackOf(elements: readonly CueLike[]): CameraAction[] {
  return elements
    .filter((e) => e.kind === "zoom" && e.props.camera !== undefined && e.props.hidden === undefined)
    .sort((a, b) => a.start - b.start)
    .map((e) => {
      const p = e.props;
      const action: CameraAction = { t: r3(e.start), do: p.camera || "frame" };
      if (p.target) action.who = p.target;
      if (p.shows) action.shows = p.shows;
      if (p.size !== undefined && p.size !== "") action.size = p.size in SHOT_SIZES ? (p.size as CameraAction["size"]) : (fillOf(p.size) ?? undefined);
      if (action.size === undefined) delete action.size;
      const crop = (p.crop ?? "").split(",").map(Number);
      // The whole box is no crop; without a target it is a fixed part of the picture.
      if (crop.length === 4 && crop.join(",") !== "0,0,1,1" && cropOk({ x: crop[0], y: crop[1], w: crop[2], h: crop[3] })) action.crop = { x: crop[0]!, y: crop[1]!, w: crop[2]!, h: crop[3]! };
      if (p.blend !== undefined && p.blend !== "" && Number.isFinite(Number(p.blend))) action.blend = Number(p.blend);
      else if (p.move !== undefined && p.move !== "" && Number.isFinite(Number(p.move))) action.move = Number(p.move);
      if (p.ease) action.ease = p.ease;
      if (p.hold !== undefined && p.hold !== "false") action.follow = false;
      if (p.blur !== undefined && p.blur !== "false") action.blur = true;
      return action;
    });
}
