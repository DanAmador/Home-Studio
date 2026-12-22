import type { FC } from "react";
import { Type } from "lucide-react";
import { api } from "@/lib/api";
import { sceneOf } from "@homestudio/contract/scenes";
import { CueRows, type TrackCue, useStable } from "../tracks";
import { r3 } from "../composition-helpers";
import { cueKey, splitCueKey, toggleMore, writePick } from "../selection";
import { useStudio } from "../studio-context";
import { useLaneHost } from "./host";
import { registerLane, type LaneContext, type LaneDef } from "../lanes";

export const TextRows: FC<{ ctx: LaneContext }> = ({ ctx }) => {
  const { name, detail, fps, run, seek } = useStudio();
  const host = useLaneHost();
  const { pick, setPick, setSel, cuePicks, setCuePicks, cueMenu, copyCue, onWord } = host;

  const moveCues = useStable((moved: TrackCue[], by: number) => {
    const edits = moved.flatMap((c) => {
      const [slot, ...rest] = c.key.split(":");
      const s = sceneOf(detail.shotsInOrder, slot!);
      return s ? [{ slot: s.slot, id: rest.join(":"), start: r3(Math.max(0, (c.from + by) / fps - s.start)) }] : [];
    });
    if (edits.length) void run(() => api.setTimes(name, edits));
  });

  const retimeCue = useStable((c: TrackCue, from: number, to: number) => {
    const [slot, ...rest] = c.key.split(":");
    const s = sceneOf(detail.shotsInOrder, slot!);
    if (!s) return;
    const id = rest.join(":");
    const start = from !== c.from ? r3(Math.max(0, from / fps - s.start)) : undefined;
    const duration = from !== c.from || to !== c.to ? r3(Math.max(1, to - from) / fps) : undefined;
    const edit = run(() => api.editElement(name, { slot: s.slot, id, start, duration }));
    void edit.then(async (d) => {
      const head = from !== c.from && onWord ? onWord(from) : null;
      const tail = to !== c.to && onWord ? onWord(to) : null;
      if (d && head) await run(() => api.setAnchor(name, { slot: s.slot, id, word: head.word, edge: head.edge }));
      if (d && tail) await run(() => api.setAnchor(name, { slot: s.slot, id, end: true, word: tail.word, edge: tail.edge }));
    });
    return edit;
  });

  const blendCue = useStable((c: TrackCue, seconds: number) => {
    const [slot, ...rest] = c.key.split(":");
    return run(() => api.editElement(name, { slot: slot!, id: rest.join(":"), props: { blend: String(seconds) } }));
  });

  const copyCueTo = useStable((c: TrackCue, from: number) => {
    const [slot, ...rest] = c.key.split(":");
    const s = sceneOf(detail.shotsInOrder, slot!);
    const el = s?.elements.find((x) => x.id === rest.join(":"));
    if (s && el && copyCue) copyCue(s.slot, el, r3(Math.max(0, Math.min(s.seconds, from / fps - s.start))));
  });

  const pickCueBlock = useStable((c: TrackCue, more?: boolean) => {
    if (host.pickCue) {
      host.pickCue(c.key, c.from, !!more);
      return;
    }
    if (more) {
      const { picks, lead } = toggleMore(cuePicks, pick?.kind === "cue" ? cueKey(pick.slot, pick.id) : null, c.key);
      setSel(writePick({ kind: "cue", ...splitCueKey(lead) }));
      setCuePicks(picks);
      return;
    }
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
      onPick={pickCueBlock}
      menu={cueRowMenu}
      onMove={moveCues}
      onRetime={retimeCue}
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
