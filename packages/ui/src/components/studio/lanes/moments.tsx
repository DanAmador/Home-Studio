import type { FC } from "react";
import { AllMomentsRows } from "../scene-rows";
import { useStudio } from "../studio-context";
import { useLaneHost } from "./host";
import { registerLane, type LaneContext, type LaneDef } from "../lanes";

export const MomentsRows: FC<{ ctx: LaneContext }> = () => {
  const { detail, run, seek, fps } = useStudio();
  const { picked } = useLaneHost();
  return <AllMomentsRows key="moments" detail={detail} picked={picked?.slot ?? null} run={run} seek={seek} fps={fps} />;
};

export const momentsLaneDef: LaneDef = {
  id: "moments",
  group: "scenes",
  label: "All highlights",
  height: 26,
  visible: (c) => c.moments && !c.focus,
  empty: () => false,
  Rows: MomentsRows,
};

registerLane(momentsLaneDef);
