import { useEffect, useRef } from "react";
import type { ElementPick, StudioPublish, StudioSelection, TimeRange } from "@homestudio/contract/api";
import { api } from "../../lib/api";
import { type Pick, splitCueKey } from "./selection";

/** What's picked on the page, as the studio holds it. */
export interface PagePicks {
  pick: Pick;
  /** More scenes picked with ⇧ or ⌘, by slot; more cues, as `<slot>:<id>`. */
  scenePicks: ReadonlySet<string>;
  cuePicks: ReadonlySet<string>;
  /** More sounds, by id. */
  soundPicks?: ReadonlySet<string>;
  /** The camera keyframe picked on the Camera lane. */
  camera: { slot: string; id: string } | null;
  /** The voice's words picked in the running text or on a word band, `<clip>:w<n>`. */
  words: string[];
  /** The range marked on the timeline (I and O, a drag on the ruler), seconds of the composition. */
  range?: TimeRange | null;
  /** The element of a scene picked on the picture, by its id or else its path from the scene's root. */
  elements?: ElementPick[];
}

/** What a picked element's path is read from: the player's document's elements, as far as a path needs them. */
export interface PathNode {
  tagName: string;
  id: string;
  parentElement: PathNode | null;
  children: ArrayLike<PathNode>;
  getAttribute(name: string): string | null;
}

/**
 * The element picked on the picture as the engine names it (loose-ends/226): the scene it is in (the nearest
 * `data-composition-id` around it), its id, else its path from that scene's root, each step its tag and place among
 * its parent's children of that tag, from 1 (`div[1]/div[3]`), and the playhead when it was picked. The player puts a
 * scene's file's root inside its host, marked `data-hf-inner-root` and its id kept as `data-hf-authored-id`: the path
 * is from that root, as it is from the root in the file. Null for a scene's root, or an element in no scene. Pure.
 */
export function elementPickOf(element: PathNode, time: number): ElementPick | null {
  const isRoot = (e: PathNode) => e.getAttribute("data-composition-id") !== null || e.getAttribute("data-hf-inner-root") !== null;
  if (isRoot(element)) return null;
  const id = element.id || element.getAttribute("data-hf-authored-id");
  const steps: string[] = [];
  for (let at: PathNode = element; ; ) {
    const parent: PathNode | null = at.parentElement;
    if (!parent) return null;
    const tag = at.tagName.toLowerCase();
    steps.unshift(`${tag}[${Array.from(parent.children).filter((c) => c.tagName.toLowerCase() === tag).indexOf(at) + 1}]`);
    const slot = isRoot(parent) ? (parent.getAttribute("data-composition-id") ?? parent.parentElement?.getAttribute("data-composition-id") ?? null) : null;
    if (isRoot(parent)) return slot === null ? null : { slot, ...(id ? { id } : { path: steps.join("/") }), time: Math.round(time * 1000) / 1000 };
    at = parent;
  }
}


/** The page's picks as the engine keeps them (HomeStudio#107): each kind its own list, the lead pick first. Pure. */
export function selectionOf({ pick, scenePicks, cuePicks, soundPicks, camera, words, range, elements }: PagePicks): StudioSelection {
  const scenes = [...new Set([...(pick?.kind === "scene" ? [pick.slot] : []), ...scenePicks])];
  const cueKeys = [...new Set([...(pick?.kind === "cue" ? [`${pick.slot}:${pick.id}`] : []), ...cuePicks])];
  return {
    scenes,
    cues: cueKeys.map(splitCueKey),
    camera: camera ? [camera] : [],
    audioClips: [...new Set([...(pick?.kind === "audio" ? [pick.id] : []), ...(soundPicks ?? [])])],
    tracks: pick?.kind === "track" ? [pick.n] : [],
    words,
    comments: pick?.kind === "comment" ? [pick.id] : [],
    ...(range ? { range: { start: range.start, end: range.end } } : {}),
    ...(elements?.length ? { elements } : {}),
  };
}

/** How long the page waits for the playhead or the picks to settle before it tells the engine. */
const SETTLE_MS = 250;

/**
 * Sends the studio's state once it has settled, but never from a hidden page, and again (`resync`) when the page
 * comes back to the front: the engine keeps the last publisher's state, so a background tab must not be it,
 * and the one the owner returns to must say what it shows. A failed publish is let go: the next change sends again.
 */
export function createPublisher(send: (state: StudioPublish) => Promise<unknown>, hidden: () => boolean) {
  let sent: string | null = null;
  let latest: string | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const push = (key: string | null) => {
    latest = key;
    clearTimeout(timer);
    if (!key || key === sent) return;
    timer = setTimeout(() => {
      if (hidden()) return;
      sent = key;
      send(JSON.parse(key) as StudioPublish).catch(() => {
        sent = null;
      });
    }, SETTLE_MS);
  };
  return {
    push,
    resync: () => {
      sent = null;
      push(latest);
    },
    stop: () => clearTimeout(timer),
  };
}

/**
 * Tells the engine what the studio shows (`PUT /api/studio`), once it has settled for a moment, so an agent
 * reading `studio_state` acts on "this clip" or "here". Only a visible page publishes, and one that comes
 * to the front (focus, visibilitychange) publishes again.
 */
export function usePublishStudio(state: StudioPublish | null): void {
  const key = state ? JSON.stringify(state) : null;
  const publisher = useRef<ReturnType<typeof createPublisher> | null>(null);
  useEffect(() => {
    const p = createPublisher((s) => api.publishStudio(s), () => document.hidden);
    const back = () => {
      if (!document.hidden) p.resync();
    };
    publisher.current = p;
    window.addEventListener("focus", back);
    document.addEventListener("visibilitychange", back);
    return () => {
      window.removeEventListener("focus", back);
      document.removeEventListener("visibilitychange", back);
      p.stop();
    };
  }, []);
  useEffect(() => publisher.current?.push(key), [key]);
}
