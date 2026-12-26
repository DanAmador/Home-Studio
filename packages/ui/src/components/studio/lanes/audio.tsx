import type { FC } from "react";
import type { AudioClip } from "@homestudio/contract/api";
import { AudioLanes } from "../audio-lane";
import { useStudio } from "../studio-context";
import { useStable } from "../tracks";
import { useLaneHost } from "./host";
import { registerLane, showsWhole, type LaneContext, type LaneDef } from "../lanes";

export const AudioRows: FC<{ ctx: LaneContext }> = ({ ctx }) => {
  const { detail, fps, edit, run, seek } = useStudio();
  const host = useLaneHost();
  const words = host.words;
  const pick = host.pick;

  // The same ones every render: a sound isn't drawn again for a clip carried along the timeline.
  const pickAudioClip = useStable((c: AudioClip, more: boolean) => {
    if (more) return host.pickMore({ kind: "audio", id: c.id });
    host.setPick({ kind: "audio", id: c.id });
    seek(Math.round(c.start * fps));
  });
  const pickAudioTrack = useStable((n: number) => host.setPick({ kind: "track", n }));
  return (
    <AudioLanes
      detail={detail}
      fps={fps}
      words={words}
      showWords={ctx.captions !== false}
      edit={edit}
      run={run}
      pickedClip={pick?.kind === "audio" ? pick.id : null}
      picked={host.soundPicks}
      pickedTrack={pick?.kind === "track" ? pick.n : null}
      onPickClip={pickAudioClip}
      onPickTrack={pickAudioTrack}
      onPeek={host.peek}
      menu={detail.source ? undefined : host.soundMenu}
    />
  );
};

export const audioLaneDef: LaneDef = {
  id: "audio",
  group: "audio",
  label: "Audio",
  height: 30,
  visible: showsWhole,
  // Its last row takes a new sound.
  empty: () => false,
  Rows: AudioRows,
};

registerLane(audioLaneDef);
