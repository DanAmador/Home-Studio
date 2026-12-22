import { Link2, Link2Off } from "lucide-react";
import type { AnchorState } from "@homestudio/contract/api";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { Panel } from "./shell";
import { anchorTrouble, anchorWords } from "./words";

type Near = { word: string; edge: "start" | "end"; text: string } | null;
/** A moment of the Script near an edge (T3.3): its id, its edge (an action's is its start) and its words. */
type NearMoment = { id: string; edge: "start" | "end"; text: string } | null;

/**
 * Where something is held to a word (HomeStudio#106) or a moment of the Script (T3.3), in the inspector:
 * what it's held to ("held to ◆ graph appears" for a moment) and why it isn't there if it isn't, with Let
 * go; or, when it isn't held, the word and the moment nearest it to hold it to.
 * On the timeline the same is done by letting one of its edges go on a word's edge in a voice row.
 */
export function AnchorPanel({
  items,
  busy,
}: {
  /**
   * Each edge that can be held: its name ("Start", "End"), its anchor if it has one, the word edge
   * nearest it to offer (null when none is near), and what holding or letting go does; and, when the
   * page offers it, the moment nearest it (`nearMoment`) with `holdMoment` (`api.setAnchor` with `moment`).
   */
  items: {
    label: string;
    state?: AnchorState;
    near: Near;
    hold: (word: string, edge: "start" | "end") => void;
    letGo: () => void;
    nearMoment?: NearMoment;
    holdMoment?: (moment: string, edge: "start" | "end") => void;
  }[];
  busy: boolean;
}) {
  const moment = (i: (typeof items)[number]) => (i.holdMoment ? (i.nearMoment ?? null) : null);
  if (items.every((i) => !i.state && !i.near && !moment(i))) return null;
  const held = items.filter((i) => i.state);
  return (
    <Panel
      title={<><Link2 className="size-3" /> {items.length > 1 ? "Starts and ends with…" : "Starts with…"}</>}
      fold={{ summary: held.length ? held.map((i) => `${i.label.toLowerCase()} on ${anchorWords(i.state!)}`).join(", ") : "a set time" }}
    >
      {items.map((item) => {
        const trouble = item.state ? anchorTrouble(item.state) : null;
        const near = item.near;
        const nearMoment = moment(item);
        return (
          <div key={item.label} className="flex items-center gap-2" data-anchor-row={item.label.toLowerCase()}>
            <span className="legend w-9 shrink-0">{item.label}</span>
            {item.state ? (
              <>
                <span className={cn("min-w-0 flex-1 truncate", trouble ? "text-amber-300" : "text-foreground")} title={trouble ?? `${item.state.ref}, at ${item.state.at ?? "?"} s of the composition`}>
                  <Link2 className="mr-1 inline size-3 align-[-2px]" style={{ color: "var(--chart-5)" }} />
                  {item.state.moment ? "held to " : ""}
                  {anchorWords(item.state)}
                  {trouble && <span className="ml-1 text-[10px]">· {trouble}</span>}
                </span>
                <Button size="xs" variant="ghost" disabled={busy} onClick={item.letGo} title={`Let go of the ${item.state.moment ? "moment" : "word"}`}>
                  <Link2Off className="size-3" /> Let go
                </Button>
              </>
            ) : near || nearMoment ? (
              <>
                <span className="min-w-0 flex-1 truncate text-muted-foreground">at a set time</span>
                {near && (
                  <Button size="xs" variant="outline" disabled={busy} onClick={() => item.hold(near.word, near.edge)} title={`Hold it to the ${near.edge} of “${near.text}”`}>
                    <Link2 className="size-3" /> With “{near.text}”{near.edge === "end" ? " end" : ""}
                  </Button>
                )}
                {nearMoment && (
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busy}
                    className="min-w-0 max-w-[50%]"
                    onClick={() => item.holdMoment!(nearMoment.id, nearMoment.edge)}
                    title={`Hold it to ${nearMoment.edge === "end" ? "the end of " : ""}“${nearMoment.text}”`}
                  >
                    <Link2 className="size-3" /> <span className="truncate">With ◆ {nearMoment.text}{nearMoment.edge === "end" ? " end" : ""}</span>
                  </Button>
                )}
              </>
            ) : (
              <span className="text-muted-foreground">at a set time</span>
            )}
          </div>
        );
      })}
      <p className="text-[10.5px] leading-snug text-muted-foreground/80">Held to a word, it moves when the word does. Or drag its edge onto a word in a voice row: it snaps there and holds.</p>
    </Panel>
  );
}
