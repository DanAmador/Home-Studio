import type { HandEdit } from "@homestudio/contract/hand-edits";
import { useStudio } from "../studio-context";
import { type ClipEdge, type TrackClip, useStable } from "../tracks";
import { useLaneHost } from "./host";

/** What every row of clips does with a click on one and with its edges: its end and its head trimmed, the timeline drawn as they go by the edit that would be sent. */
export function useClipEdges() {
  const { edit, fps } = useStudio();
  const { headTrim, tryTrim, setPick, pickMore } = useLaneHost();
  const endTrim = (c: TrackClip, to: number): HandEdit => ({ do: "trimEnd", slot: c.key, seconds: (to - c.from) / fps });
  const pickClip = useStable((c: TrackClip, more?: boolean) => (more ? pickMore : setPick)({ kind: "scene", slot: c.key }));
  const retrimClip = useStable((c: TrackClip, to: number) => edit(endTrim(c, to)));
  const retrimClipHead = useStable((c: TrackClip, from: number) => {
    const trim = headTrim?.(c, from);
    return trim ? edit(trim) : undefined;
  });
  const tryEdge = useStable((c: TrackClip, edge: ClipEdge, frame: number | null) => {
    if (frame === null || !tryTrim) return tryTrim?.(null, null) ?? false;
    const end = edge === "tail" ? edge : "head";
    if (frame === (end === "tail" ? c.to : c.from)) return tryTrim(null, { slot: c.key, end });
    return tryTrim(end === "tail" ? endTrim(c, frame) : (headTrim?.(c, frame) ?? null), { slot: c.key, end });
  });
  return { pickClip, retrimClip, retrimClipHead, tryEdge };
}
