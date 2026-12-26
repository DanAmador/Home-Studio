import type { CompositionDetail, RangeCut } from "@homestudio/contract/api";
import { planCut } from "@homestudio/contract/hand-edits";
import { closeAbove, isHolding, placedLeaves } from "@homestudio/contract/scenes";
import { dropOwnWordPins } from "./anchors";
import { adoptIfNeeded, cutRangeIn, followClipsIn, recordSpans, relinkUnderIn } from "./audio";
import { markCutAway } from "./ranges";
import { CompositionError, type CompositionFolders, type CompositionRecord, r3, type ShotRecord } from "./record";
import { headIn, playsFootage, splitApart } from "./retime";
import { lengthIn } from "./scene-length";
import { removeIn } from "./scenes";
import { syncHosts } from "./root";
import { prune } from "./tree";
import { TIMELINE_FPS } from "./timeline";

/**
 * A range of the timeline, the studio's I to O (seconds of the composition), taken out as one change:
 * the CapCut ripple delete. Each scene is cut by the operations the timeline already has, all in one
 * change so Undo takes the whole cut back:
 *
 * - a scene inside the range goes;
 * - one the range cuts the head of starts later in its footage (its cues kept to their moments, those
 *   cut off kept hidden, as a trim of the head keeps them);
 * - one it cuts the tail of ends where the range begins;
 * - one it cuts through is split at the range's end and its first half ends where the range begins.
 *
 * Every clip on every track is cut the same way (`cutRangeIn`), so the sound stays with the picture,
 * and what holds to the voice's words is placed again as the change settles. A scene the range only
 * cuts into must play footage of its own; one playing another composition goes only whole (cut inside
 * it from there). Everything is checked before anything is written.
 */

export { planCut };

/** A time snapped to the nearest frame. */
const toFrame = (t: number, fps = TIMELINE_FPS) => r3(Math.round(t * fps) / fps);

export function cutRange(io: CompositionFolders, name: string, range: RangeCut): Promise<CompositionDetail> {
  return io.one(name, async () => {
    const done = await rangeIn(io, name, range.start, range.end);
    return io.editRead(name, `Composition: ${name}, ${done.start}–${done.end} s cut${done.what.length ? ` (${done.what.join(", ")})` : ""}`);
  });
}

/**
 * `cutRange`'s change made, inside a change already queued (`io.one`) and left for it to commit: a word cut
 * on a recording's scene takes its spans out by it too (`word-cut.ts`). `start` and `end` are seconds of the
 * composition, snapped to frames and held to the composition's end; what it cut as it was snapped, and what it
 * did, for the change's name.
 */
export async function rangeIn(io: CompositionFolders, name: string, startAt: number, endAt: number): Promise<{ start: number; end: number; what: string[] }> {
  if (!Number.isFinite(startAt) || !Number.isFinite(endAt) || startAt < 0 || endAt <= startAt) {
    throw new CompositionError(400, "A range runs from a moment to a later one, in seconds of the composition, 0 or more.");
  }
  const record = await io.writable(name);
  const before = recordSpans(record);
  const detail = await io.read(name);
  // Planned on the scenes that play footage, at any depth: a holder is cut through its scenes.
  const scenes = placedLeaves(detail.shotsInOrder);
  const total = detail.shotsInOrder.reduce((m, s) => Math.max(m, s.start + s.seconds), 0);
  const start = toFrame(startAt);
  const end = Math.min(toFrame(endAt), r3(total));
  if (end - start < 1 / TIMELINE_FPS - 1e-6) throw new CompositionError(400, `A range to cut is a frame or more inside "${name}" (0 to ${r3(total)} s).`);
  const cuts = planCut(scenes, start, end);
  // What's left at the top level once the scenes it covers go, with the holders they leave empty.
  const gone = new Set(cuts.filter((c) => c.do === "remove").map((c) => c.slot));
  const left: CompositionRecord = { ...record, shots: structuredClone(record.shots) };
  const drop = (level: ShotRecord[]): ShotRecord[] => level.filter((s) => !gone.has(s.slot)).map((s) => (isHolding(s) ? { ...s, scenes: drop(s.scenes) } : s));
  left.shots = drop(left.shots);
  prune(left);
  if (left.shots.length === 0) throw new CompositionError(409, "That range covers every scene; a composition keeps at least one.");
  for (const c of cuts) {
    if (c.do !== "remove" && !(await playsFootage(io, name, c.slot))) {
      throw new CompositionError(409, `${c.slot} plays no footage of its own, so a range takes it out only whole; go inside it to cut there.`);
    }
  }

  // Adopt any legacy unadopted audio links while scenes are still in their original positions.
  await adoptIfNeeded(io, name, scenes);

  // The cuts of the show are marked (and a version 1 file turned into version 2) while the show's seconds still mean what they did.
  await markCutAway(io, name, { start, end });

  // From the last scene back, each edit in that scene's own seconds as planned, at its own level.
  for (const c of [...cuts].reverse()) {
    const s = scenes.find((x) => x.slot === c.slot)!;
    if (c.do === "remove") await removeIn(io, name, [c.slot]);
    else if (c.do === "head") await headIn(io, name, c.slot, r3(s.head + c.by * s.rate));
    else if (c.do === "tail") await lengthIn(io, name, c.slot, c.keep);
    else {
      await splitApart(io, name, c.slot, c.from);
      await lengthIn(io, name, c.slot, c.keep);
    }
  }
  const clips = await cutRangeIn(io, name, start, end);
  // A clip above plays on whole, over the moment it was over: its sound goes with it.
  const above = new Set(record.above?.map((a) => a.slot));
  if (above.size) {
    const now = await io.record(name);
    closeAbove(before, now.shots, now.above!, start, end);
    await io.writeRecord(name, now);
    await syncHosts(io, name, now);
    await followClipsIn(io, name, new Map([...before].filter(([slot]) => above.has(slot))), recordSpans(now));
  }
  await relinkUnderIn(io, name, placedLeaves((await io.read(name)).shotsInOrder));
  await dropOwnWordPins(io, name);

  const what = cuts.map((c) => (c.do === "remove" ? `without ${c.slot}` : c.do === "through" ? `${c.slot} cut through` : `${c.slot} trimmed`));
  if (clips) what.push(`${clips} audio ${clips === 1 ? "clip" : "clips"} cut or moved up`);
  return { start, end, what };
}
