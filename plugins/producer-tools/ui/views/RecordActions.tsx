import { useEffect, useState } from "react";
import type { ProducerSummary } from "@homestudio/contract/api";
import { RecordButton, RecordPanel, useRecordRun } from "../components/studio/record";

/**
 * Record, beside New composition on a project made with a producer that records: the button, and its panel on the
 * row below. A recording running shows itself, whoever started it, and stays open once it ends, to say how.
 */
export function RecordActions({ producer }: { producer: ProducerSummary }) {
  const [open, setOpen] = useState(false);
  const live = useRecordRun(producer).data?.state === "recording";
  useEffect(() => {
    if (live) setOpen(true);
  }, [live]);
  return (
    <>
      <RecordButton producer={producer} open={open} onOpen={() => setOpen((o) => !o)} />
      {open && (
        <div className="basis-full">
          <RecordPanel producer={producer} />
        </div>
      )}
    </>
  );
}
