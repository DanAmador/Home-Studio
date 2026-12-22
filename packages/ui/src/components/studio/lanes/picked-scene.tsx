import type { FC } from "react";
import { footageOf } from "../composition-helpers";
import { PickedSceneRows } from "../scene-rows";
import { useStudio } from "../studio-context";
import { useLaneHost } from "./host";
import { registerLane, type LaneContext, type LaneDef } from "../lanes";

export const PickedSceneRowsWrapper: FC<{ ctx: LaneContext }> = () => {
  const { detail, run, seek, fps } = useStudio();
  const { picked } = useLaneHost();
  if (!picked || picked.scenes) return null;
  return <PickedSceneRows key={`picked:${picked.slot}`} detail={detail} scene={picked} footage={footageOf(detail, picked)} run={run} seek={seek} fps={fps} />;
};

export const pickedSceneLaneDef: LaneDef = {
  id: "pickedScene",
  group: "scenes",
  label: "The picked scene",
  pinned: true,
  height: 30,
  visible: () => true,
  empty: () => false,
  Rows: PickedSceneRowsWrapper,
};

registerLane(pickedSceneLaneDef);
