import { memo, type FC } from "react";
import { MotionRows } from "../motion-rows";
import { scenePlaying, type Run } from "../composition-helpers";
import { usePlayheadSelect, useStudio } from "../studio-context";
import type { PlayerElement } from "../project-panels";
import { useLaneHost } from "./host";
import { registerLane, showsAdvanced, type LaneContext, type LaneDef } from "../lanes";

export const PlayingMotionRows = memo(function PlayingMotionRows({ name, player, fps, seek, run }: { name: string; player: PlayerElement | null; fps: number; seek: (frame: number) => void; run: Run }) {
  const { detail } = useStudio();
  const scene = usePlayheadSelect((t) => scenePlaying(detail, t));
  return scene ? <MotionRows key={`motion:${scene.slot}`} name={name} player={player} scene={scene} fps={fps} seek={seek} run={run} /> : null;
});

export const MotionRowsWrapper: FC<{ ctx: LaneContext }> = () => {
  const { name, fps, seek, run } = useStudio();
  const { picked, player } = useLaneHost();
  return picked && !picked.scenes ? (
    <MotionRows key={`motion:${picked.slot}`} name={name} player={player} scene={picked} fps={fps} seek={seek} run={run} />
  ) : (
    <PlayingMotionRows name={name} player={player} fps={fps} seek={seek} run={run} />
  );
};

export const motionLaneDef: LaneDef = {
  id: "motion",
  group: "advanced",
  label: "Motion",
  height: 30,
  visible: showsAdvanced,
  empty: () => false,
  Rows: MotionRowsWrapper,
};

registerLane(motionLaneDef);
