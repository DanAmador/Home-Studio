import type { FC } from "react";
import { useLaneHost } from "./host";
import { registerLane, type LaneContext, type LaneDef } from "../lanes";

export const CommentsRows: FC<{ ctx: LaneContext }> = () => {
  const host = useLaneHost();
  return <>{host.commentLane}</>;
};

export const commentsLaneDef: LaneDef = {
  id: "comments",
  group: "comments",
  label: "Comments",
  height: 30,
  visible: () => true,
  empty: () => false,
  Rows: CommentsRows,
};

registerLane(commentsLaneDef);
