/**
 * A change Claude made, said the way the owner reads the timeline rather than the way the history writes it:
 * a cue by its kind instead of its id (`graph-scene-…-caption-1` is a caption), a moment by its words
 * (`moment:<scene>/beat:zoom-in services#1/start+0 ("zoom-in services")` is ◆ zoom-in services). The chip's
 * tooltip keeps the history's own words. Pure.
 */

const KINDS = "caption|zoom|highlight|title|text|lower-third|callout";
/** A cue's id as HomeStudio makes them: its scene's slot, its kind, then a counter or a stamp. */
const CUE_ID = new RegExp(`\\b[\\w.]+(?:-[\\w.]+)*-(${KINDS})-[\\w]+\\b`, "g");
/** A moment as an anchor names it, with its words in quotes after it. */
const MOMENT = /moment:.*?\("([^"]+)"\)/g;

export function changeWords(subject: string): string {
  const said = subject
    .replace(MOMENT, "◆ $1")
    .replace(CUE_ID, "$1")
    // `set_cue` says "cue <id>": the cue itself is what changed.
    .replace(/^cue (\S+)/, "$1")
    .trim();
  return said.charAt(0).toUpperCase() + said.slice(1);
}
