import type { FC } from "react";
import { Trash2 } from "lucide-react";
import type { AudioClip } from "@homestudio/contract/api";
import { AudioLanes } from "../audio-lane";
import type { MenuItem } from "../studio-toolbar";
import { useStudio } from "../studio-context";
import { useLaneHost } from "./host";
import { registerLane, showsWhole, type LaneContext, type LaneDef } from "../lanes";

export const AudioRows: FC<{ ctx: LaneContext }> = () => {
  const { detail, fps, edit, run, seek } = useStudio();
  const host = useLaneHost();
  const words = host.words;
  const pick = host.pick;

  const pickAudioClip = (c: AudioClip) => {
    host.setPick({ kind: "audio", id: c.id });
    seek(Math.round(c.start * fps));
  };
  const pickAudioTrack = (n: number) => host.setPick({ kind: "track", n });
  const audioMenu = (c: AudioClip): MenuItem[] => [
    {
      id: "delete",
      label: "Delete the audio clip",
      icon: Trash2,
      danger: true,
      run: () => host.remove?.({ kind: "audio", id: c.id, words: "" }),
    },
  ];

  return (
    <AudioLanes
      detail={detail}
      fps={fps}
      words={words}
      edit={edit}
      run={run}
      pickedClip={pick?.kind === "audio" ? pick.id : null}
      pickedTrack={pick?.kind === "track" ? pick.n : null}
      onPickClip={pickAudioClip}
      onPickTrack={pickAudioTrack}
      onPeek={host.peek}
      menu={detail.source ? undefined : audioMenu}
    />
  );
};

export const audioLaneDef: LaneDef = {
  id: "audio",
  group: "audio",
  label: "Audio",
  height: 30,
  visible: showsWhole,
  empty: (c) => c.detail.audio.tracks.length === 0 && !c.soundOffered,
  add: (c) => ({
    label: "Sound",
    hint: "Music or a voice, each on its own track: drag a sound from the Library's Audio tab, or a sound file, onto the timeline",
    run: () => c.host?.say?.("Drag a sound from the Library's Audio tab, or a sound file from your computer, onto the timeline: it goes on a track of its own"),
  }),
  Rows: AudioRows,
};

registerLane(audioLaneDef);
