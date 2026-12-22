import type { MadeBy as Maker } from "@homestudio/contract/api";
import { madeByLine, madeByTitle, madeByWho, runName } from "@/lib/made-by";
import { formatDateTime } from "@/lib/format";
import { workflowsHref } from "@/lib/route";
import { cn } from "@/lib/utils";

/**
 * The one "Made by" line (gig-stress-test 352) every made thing shows: who or what made it and when, a run's name a link to it.
 * `missing` is what a thing made before this was kept says; left out, it shows nothing then.
 */
export function MadeBy({ madeBy, verb = "Made", missing = false, className }: { madeBy: Maker | null | undefined; verb?: string; missing?: boolean; className?: string }) {
  const look = cn("tc text-[12px] text-muted-foreground", className);
  if (!madeBy) return missing ? <p className={look}>{madeByLine(null, verb)}</p> : null;
  if (madeBy.by !== "run" || !madeBy.run) return <p className={look} title={madeByTitle(madeBy)}>{madeByLine(madeBy, verb)}</p>;
  const rest = madeByWho(madeBy).split(" · ").slice(1);
  return (
    <p className={look} title={madeByTitle(madeBy)}>
      {verb} by{" "}
      <a href={workflowsHref(madeBy.workflow ?? null, madeBy.run)} className="underline-offset-2 hover:text-foreground hover:underline">
        run {runName(madeBy.run)}
      </a>
      {rest.map((part) => ` · ${part}`).join("")}
      {madeBy.at ? ` · ${formatDateTime(madeBy.at)}` : ""}
    </p>
  );
}
