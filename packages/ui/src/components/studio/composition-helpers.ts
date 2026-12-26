import type { CompositionDetail, CompositionShot, CueElement, Footage } from "@homestudio/contract/api";
import { placedLeaves } from "@homestudio/contract/scenes";
import { mediaUrl } from "@/lib/api";
import { cutsHref } from "@/lib/route";
import type { TrackClip } from "./tracks";

/** The composition studio's frame rate: the timeline, the playhead and every drag snap to its frames. */
export const FPS = 30;

/** Seconds to the millisecond, as the engine keeps them. */
export const r3 = (n: number) => Math.round(n * 1000) / 1000;

/** An edit of the composition: it answers with the composition as it is now, or null when it failed (the page says why). */
export type Run = (work: () => Promise<CompositionDetail>) => Promise<CompositionDetail | null>;

/** The words a cue shows, for its block: its parts', or its label, or its kind. */
export const cueWords = (e: CueElement) => e.words.map((w) => w.text).filter(Boolean).join(" · ") || e.props.label || "";

/** A cue trimmed out of its scene (HomeStudio#102): hidden by a trim of its head, or starting past its end. Kept, not shown. */
export const trimmedOut = (e: CueElement, s: CompositionShot) => e.props.hidden !== undefined || e.start >= s.seconds - 1e-6;

/** A brought-in project's footage under `shots/<shot>/`, or the producer's shot HomeStudio copied in. */
export function pictureOf(detail: CompositionDetail, s: CompositionShot, f: Footage | undefined): TrackClip["picture"] {
  // A recording plays from the library; its thumbnail is the library's.
  if (s.recording) return { kind: "image", src: `/api/library/recordings/${s.recording.split("/").map(encodeURIComponent).join("/")}/thumbnail` };
  // A scene whose footage isn't on disk has no thumbnail or clip to load.
  if (f && !f.present) return undefined;
  // A scene made from a case before it's filmed has no shot yet, and an authored scene has no filmed shot of its own
  // (filmedAt says so): asking the engine for its thumbnail only gets a 404.
  if (!detail.source) return s.shot && s.filmedAt ? { kind: "image", src: mediaUrl("thumb", s.producer, s.shot, s.filmedAt) } : undefined;
  if (!f) return undefined;
  const base = `/api/compositions/${encodeURIComponent(detail.name)}/files/shots/${encodeURIComponent(s.shot)}`;
  return f.media === "still" ? { kind: "image", src: `${base}/still.png` } : { kind: "video", src: `${base}/clip.mp4` };
}

/** The scene that plays footage the playhead is in or last passed (the first before any), at any depth: where Add puts what it adds. */
export function sceneAt(detail: CompositionDetail, time: number): CompositionShot | undefined {
  const leaves = placedLeaves(detail.shotsInOrder);
  for (let i = leaves.length - 1; i >= 0; i--) if (time >= leaves[i]!.start - 1e-6) return leaves[i];
  return leaves[0];
}
/** The scene that plays footage at `time`, at any depth, none past the last. */
export const scenePlaying = (detail: CompositionDetail, time: number) => placedLeaves(detail.shotsInOrder).find((s) => time >= s.start && time < s.start + s.seconds);

export const footageOf = (detail: CompositionDetail, s: CompositionShot) => detail.footage.find((f) => f.shot === (detail.source ? s.shot : s.slot));

/** A composition's title, or its name when it has none of its own. */
export const titleOf = (d: CompositionDetail | undefined, name: string) => (d?.title && d.title !== d.name ? d.title : name);

/** A cut's chip: "Cut of <show title>" (the source composition's title, or a recording's folder) opening the show's cuts; null when it is not a cut. Never a file path. */
export function cutChip(cut: CompositionDetail["cut"], all: { name: string; title?: string | null }[] | undefined): { label: string; href: string } | null {
  if (!cut) return null;
  const { source, kind } = cut.source;
  const found = all?.find((c) => c.name === source)?.title;
  const show = found || (kind === "recording" ? source.split("/")[0] : source);
  return { label: `Clip of ${show}`, href: cutsHref(source) };
}
