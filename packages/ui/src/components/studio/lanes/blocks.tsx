import type { FC } from "react";
import { BlocksRow } from "../blocks-row";
import { useRegistryTitles } from "../registry-titles";
import { useStudio } from "../studio-context";
import { hasOverlays, registerLane, type LaneContext, type LaneDef } from "../lanes";

export const BlocksRows: FC<{ ctx: LaneContext }> = () => {
  const { detail, fps, seek } = useStudio();
  const registryTitles = useRegistryTitles(detail);
  return <BlocksRow key="blocks" detail={detail} fps={fps} seek={seek} titles={registryTitles} />;
};

export const blocksLane: LaneDef = {
  id: "blocks",
  group: "tracks",
  label: "Blocks",
  height: 26,
  visible: (c) => hasOverlays(c.detail),
  empty: () => false,
  Rows: BlocksRows,
};

registerLane(blocksLane);
