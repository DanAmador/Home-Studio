import type { FC } from "react";
import { InsideRows } from "../inside-rows";
import { useStudio } from "../studio-context";
import { useLaneHost } from "./host";
import { registerLane, showsAdvanced, type LaneContext, type LaneDef } from "../lanes";

export const InsideRowsWrapper: FC<{ ctx: LaneContext }> = () => {
  const { name, detail, fps, seek, run } = useStudio();
  const { levels = [], path, setPath } = useLaneHost();
  return (
    <>
      {levels
        .filter((l) => !l.holding)
        .map((l) => (
          <InsideRows key={`inside:${l.id}`} level={l} fps={fps} seek={seek} onEnter={(id) => setPath([...path, id])} composition={name} run={run} editable={!detail.source} />
        ))}
    </>
  );
};

export const insideLaneDef: LaneDef = {
  id: "inside",
  group: "advanced",
  label: "Inside",
  pinned: true,
  height: 30,
  visible: showsAdvanced,
  empty: () => false,
  Rows: InsideRowsWrapper,
};

registerLane(insideLaneDef);
