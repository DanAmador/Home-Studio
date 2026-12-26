import type { FC } from "react";
import { Type } from "lucide-react";
import { api } from "@/lib/api";
import { sceneOf } from "@homestudio/contract/scenes";
import { CueRows, type TrackCue, useStable } from "../tracks";
import { r3 } from "../composition-helpers";
import { splitCueKey } from "../selection";
import { useStudio } from "../studio-context";
import { useLaneHost } from "./host";
import { everyClip, wholeCue } from "../scene-level";
import { registerLane, type LaneContext, type LaneDef } from "../lanes";

export const TextRows: FC<{ ctx: LaneContext }> = ({ ctx }) => {
  const { name, detail, fps, edit, run, seek } = useStudio();
  const host = useLaneHost();
  const { pick, setPick, cuePicks, pickMore, cueMenu, copyCue } = host;

  /** A second of the composition in the seconds of its clip `s`: before it or past its end too, where another clip plays the text then. A brought-in project's stays in its scene. */
  const inClip = (s: { start: number }, second: number) => r3(Math.max(detail.source ? 0 : -s.start, second - s.start));

  /** The edits that move texts by `by` frames, each whole. */
  const movedBy = (moved: TrackCue[], by: number) =>
    moved.flatMap((c) => {
      const cue = splitCueKey(c.key);
      const [s, whole] = [sceneOf(everyClip(detail), cue.slot), wholeCue(detail, cue)];
      return s && whole ? [{ ...cue, start: inClip(s, (Math.round(whole.from * fps) + by) / fps) }] : [];
    });
  const moveCues = useStable((moved: TrackCue[], by: number) => {
    const edits = movedBy(moved, by);
    if (edits.length) void edit({ do: "textTimes", edits });
  });

  const retimeCue = useStable((c: TrackCue, from: number, to: number) => {
    if (from === c.from && to === c.to) return;
    if (to - from === c.to - c.from) return edit({ do: "textTimes", edits: movedBy([c], from - c.from) });
    const cue = splitCueKey(c.key);
    const [s, whole] = [sceneOf(everyClip(detail), cue.slot), wholeCue(detail, cue)];
    if (!s || !whole) return;
    // The end that isn't dragged stays where it is.
    const begins = from === c.from ? whole.from : from / fps;
    const start = from === c.from ? undefined : inClip(s, begins);
    return edit({ do: "textTimes", edits: [{ ...cue, start, duration: r3(Math.max(1 / fps, (to === c.to ? whole.to : to / fps) - begins)) }] });
  });

  const blendCue = useStable((c: TrackCue, seconds: number) => {
    const [slot, ...rest] = c.key.split(":");
    return run(() => api.editElement(name, { slot: slot!, id: rest.join(":"), props: { blend: String(seconds) } }));
  });

  const copyCueTo = useStable((c: TrackCue, from: number) => {
    const [slot, ...rest] = c.key.split(":");
    const s = sceneOf(everyClip(detail), slot!);
    const el = s?.elements.find((x) => x.id === rest.join(":"));
    if (s && el && copyCue) copyCue(s.slot, el, inClip(s, from / fps));
  });

  const pickCueBlock = useStable((c: TrackCue, more?: boolean) => {
    if (host.pickCue) {
      host.pickCue(c.key, c.from, !!more);
      return;
    }
    if (more) return pickMore({ kind: "cue", ...splitCueKey(c.key) });
    setPick({ kind: "cue", ...splitCueKey(c.key) });
    seek(c.from);
  });

  const cueRowMenu = useStable((c: TrackCue) => cueMenu(c.key));

  return (
    <CueRows
      cues={ctx.cues as TrackCue[]}
      selected={pick?.kind === "cue" ? `${pick.slot}:${pick.id}` : null}
      picked={cuePicks}
      icon={Type}
      title="Text & effects"
      row="text"
      locked={!!detail.rows?.locked?.includes("text")}
      hidden={!!detail.rows?.hidden?.includes("text")}
      onPick={pickCueBlock}
      menu={cueRowMenu}
      onMove={moveCues}
      onRetime={retimeCue}
      onPeek={host.peek}
      onCopy={copyCueTo}
      onBlend={detail.source ? undefined : blendCue}
    />
  );
};

export const textLaneDef: LaneDef = {
  id: "text",
  group: "overlays",
  label: "Text & effects",
  height: 30,
  visible: () => true,
  empty: (c) => c.cues.length === 0,
  add: (c) => ({
    label: "Text",
    hint: "Words, captions, zooms and highlights over the picture: pick a kind in the Library's Text tab, or Caption, Zoom or Highlight above the timeline",
    run: () => c.host?.say?.("Pick a kind in the Library's Text tab to add it at the playhead, or Caption, Zoom or Highlight above the timeline"),
  }),
  Rows: TextRows,
};

registerLane(textLaneDef);
