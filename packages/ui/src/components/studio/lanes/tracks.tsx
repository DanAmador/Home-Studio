import type { FC } from "react";
import { useStudio } from "../studio-context";
import { RecordingTracksLane } from "../track-bands";
import { hasRecordings, registerLane, type LaneContext, type LaneDef } from "../lanes";

export const TracksRows: FC<{ ctx: LaneContext }> = () => {
  const { detail, fps } = useStudio();
  return <RecordingTracksLane key="tracks" detail={detail} fps={fps} />;
};

export const tracksLane: LaneDef = {
  id: "tracks",
  group: "tracks",
  label: "What HomeStudio found",
  height: 26,
  visible: (c) => c.found !== false && hasRecordings(c.detail),
  empty: () => false,
  Rows: TracksRows,
};

registerLane(tracksLane);
