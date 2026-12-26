import type { FC } from "react";
import { CaptionRow } from "../captions-row";
import { useStudio } from "../studio-context";
import { registerLane, showsWhole, type LaneContext, type LaneDef } from "../lanes";

export const CaptionsRows: FC<{ ctx: LaneContext }> = () => {
  const { detail, fps, seek } = useStudio();
  return <CaptionRow captions={detail.captions} fps={fps} seek={seek} />;
};

export const captionsLane: LaneDef = {
  id: "captions",
  group: "words",
  label: "Captions",
  height: 26,
  visible: (c) => c.captions !== false && !!c.detail.captions?.groups.length && showsWhole(c),
  empty: () => false,
  Rows: CaptionsRows,
};

registerLane(captionsLane);
