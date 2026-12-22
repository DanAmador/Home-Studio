import type { MadeBy } from "@homestudio/contract/api";
import { formatDateTime } from "./format";

/**
 * What made a thing, in words (gig-stress-test 352): one line for every made thing, from the one MadeBy the engine keeps.
 * Nothing is guessed: a thing made before its maker was kept says so.
 */

/** A run's id without its date and time: `comedian-set-14c1` of `20261101-194351-comedian-set-14c1`. */
export const runName = (run: string): string => /^\d{8}-\d{6}-(.+)$/.exec(run)?.[1] ?? run;

/** Who: "you", "Claude (set_about, turn 3)", "run comedian-set-14c1 · cut-bits@2.0.0", "HomeStudio", "outside HomeStudio". */
export function madeByWho(m: MadeBy): string {
  switch (m.by) {
    case "person":
      return "you";
    case "claude": {
      const said = [m.tool, m.turn !== undefined ? `turn ${m.turn}` : null].filter(Boolean).join(", ");
      return said ? `Claude (${said})` : "Claude";
    }
    case "run":
      return [`run ${m.run ? runName(m.run) : "?"}`, m.node ?? m.item, m.promptHash ? `prompt ${m.promptHash.slice(0, 6)}` : null].filter(Boolean).join(" · ");
    case "engine":
      return "HomeStudio";
    case "outside":
      return "outside HomeStudio";
  }
}

/** The whole line: "Made by you · 2026-11-01 14:02"; `verb` for what was done ("Saved", "Set", "Asked"); with none, that it was made before this was kept. */
export function madeByLine(m: MadeBy | null | undefined, verb = "Made"): string {
  if (!m) return `${verb} before HomeStudio kept who made it`;
  const when = m.at ? ` · ${formatDateTime(m.at)}` : "";
  return m.by === "outside" ? `${verb} outside HomeStudio${when}` : `${verb} by ${madeByWho(m)}${when}`;
}

/** Everything it says, for a tooltip: the run's item and the full prompt hash, which the line shortens. */
export function madeByTitle(m: MadeBy): string {
  return [m.at, m.tool && `tool ${m.tool}`, m.run && `run ${m.run}`, m.item && `item ${m.item}`, m.node && `node ${m.node}`, m.workflow && `workflow ${m.workflow}`, m.promptHash && `prompt ${m.promptHash}`].filter(Boolean).join("\n");
}
