import type { FC } from "react";
import { addCamera, CameraLane } from "../camera-lane";
import { itemOf } from "../selection";
import { useStudio } from "../studio-context";
import { useLaneHost } from "./host";
import { hasCamera, registerLane, type LaneContext, type LaneDef } from "../lanes";

export const CameraRows: FC<{ ctx: LaneContext }> = () => {
  const { detail, fps, seek, run } = useStudio();
  const { words, pick, setPick } = useLaneHost();
  const cameraPicks = (i: number | null) => {
    // One pick: a camera key is `item:camera:<n>`; an empty answer lets go only of a camera key.
    if (i !== null) setPick({ kind: "item", lane: "camera", id: String(i) });
    else if (itemOf(pick, "camera") !== null) setPick(null);
  };
  return <CameraLane detail={detail} fps={fps} words={words} seek={seek} run={run} onPicked={cameraPicks} />;
};

export const cameraLaneDef: LaneDef = {
  id: "camera",
  group: "overlays",
  label: "Camera",
  height: 30,
  visible: (c) => !c.detail.source,
  empty: (c) => !hasCamera(c.detail),
  add: (c) => ({
    label: "Camera",
    hint: "Frame a region of the scene at the playhead, medium: the first key on the Camera lane",
    run: () => {
      const host = c.host;
      if (host?.run && host?.playhead) {
        addCamera(c.detail, host.run, host.playhead.get(), "frame", host.regionsOf ?? (() => []));
      }
    },
  }),
  Rows: CameraRows,
};

registerLane(cameraLaneDef);
