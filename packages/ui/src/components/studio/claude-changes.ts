import type { CompositionDetail, ConversationEntry } from "@homestudio/contract/api";
import { sceneOf } from "@homestudio/contract/scenes";
import { cueKey, type Pick } from "./selection";

/**
 * Claude's changes on the timeline (T4.2): a change chip in the drawer seeks the playhead to where the
 * change is, picks its scene or cue, and flashes its block on the timeline, found by the `data-clip`,
 * `data-cue` and `data-overlay-block` the clips, cue blocks and the shut Overlays row's blocks carry.
 */

export type ChangeEntry = Extract<ConversationEntry, { kind: "change" }>;

/** A value inside a `[attr="…"]` selector. */
const quote = (value: string) => `"${value.replace(/["\\]/g, "\\$&")}"`;

/**
 * Where a change is, as the page shows it now: the frame to seek to, what to pick, and the timeline blocks
 * to flash, as selectors tried in turn (a cue's block, else its scene's clip when the cue's lane isn't drawn).
 */
export function changeTarget(change: ChangeEntry, detail: CompositionDetail, fps: number): { frame: number | null; pick: Pick; block: string[] } {
  const scene = change.slot ? sceneOf(detail.shotsInOrder, change.slot) : undefined;
  const cue = change.cue && scene?.elements.some((e) => e.id === change.cue) ? change.cue : null;
  const at = change.time ?? scene?.start;
  const frame = at === undefined ? null : Math.max(0, Math.min(Math.round(detail.seconds * fps), Math.round(at * fps)));
  const clip = scene ? `[data-clip=${quote(scene.slot)}]` : null;
  if (scene && cue) {
    const key = quote(cueKey(scene.slot, cue));
    return { frame, pick: { kind: "cue", slot: scene.slot, id: cue }, block: [`[data-cue=${key}], [data-overlay-block=${key}]`, clip!] };
  }
  if (scene) return { frame, pick: { kind: "scene", slot: scene.slot }, block: [clip!] };
  return { frame, pick: null, block: [] };
}

/** A brief glow on the timeline blocks the first of `selectors` that finds any, scrolled into view: where Claude's change landed. */
export function flashOnTimeline(selectors: string[]): void {
  if (selectors.length === 0) return;
  // After the pick and the seek have drawn (a timer, not a frame: it runs in a tab that isn't drawing too).
  setTimeout(() => {
    const found = selectors.map((s) => [...document.querySelectorAll<HTMLElement>(s)]).find((f) => f.length > 0) ?? [];
    found[0]?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" });
    for (const el of found) {
      el.dataset.claudeFlash = "";
      el.animate?.(
        [
          { boxShadow: "0 0 0 2px var(--primary), 0 0 22px 4px var(--primary)", offset: 0 },
          { boxShadow: "0 0 0 2px var(--primary), 0 0 22px 4px var(--primary)", offset: 0.4 },
          { boxShadow: "0 0 0 0 transparent" },
        ],
        { duration: 1400, easing: "ease-out" },
      ).finished.then(() => delete el.dataset.claudeFlash, () => undefined);
    }
  }, 60);
}

/** The turns of a conversation: each message with what followed it, up to its end. */
export function turnsOf(entries: ConversationEntry[]): { n: number; entries: ConversationEntry[] }[] {
  // `n` counts the messages, as the engine's turn routes do.
  const turns: { n: number; entries: ConversationEntry[] }[] = [];
  let asked = 0;
  for (const entry of entries) {
    if (entry.kind === "user") turns.push({ n: ++asked, entries: [] });
    else if (turns.length === 0) turns.push({ n: 0, entries: [] });
    turns.at(-1)!.entries.push(entry);
  }
  return turns;
}

/** A numbered plan in Claude's words: two or more lines starting `1.`, `2.` (or `1)`). */
export const isPlan = (text: string) => (text.match(/^\s*\d+[.)]\s+\S/gm) ?? []).length >= 2;
