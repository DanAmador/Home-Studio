import type { FC } from "react";
import { useLaneHost } from "./host";
import { hasRecordings, registerLane, type LaneContext, type LaneDef } from "../lanes";

export const CutsRows: FC<{ ctx: LaneContext }> = () => {
  const host = useLaneHost();
  return <>{host.cutsLane.lane}</>;
};

export const CutsInspector: FC<{ ctx: LaneContext }> = () => {
  const host = useLaneHost();
  return <>{host.cutsLane.inspector}</>;
};

export const cutsLaneDef: LaneDef = {
  id: "cuts",
  group: "scenes",
  label: "Clips",
  height: 28,
  visible: (c) => !c.focus && hasRecordings(c.detail),
  empty: (c) => !c.cuts,
  Rows: CutsRows,
  Inspector: CutsInspector,
};

registerLane(cutsLaneDef);
