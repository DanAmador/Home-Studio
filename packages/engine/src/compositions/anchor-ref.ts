import type { AnchorState } from "@homestudio/contract/api";

/**
 * An anchor as written on an element (HomeStudio#106): `data-anchor="<clip>:w<n>/<start|end>±<frames>"`,
 * or held to a moment of the Script (T3.3) `data-anchor="moment:<id>/<start|end>±<frames>"`. Pure.
 */

const PATTERN = /^([A-Za-z][\w-]*):(w\d+)\/(start|end)([+-]\d+)?$/;
const MOMENT = /^moment:(.+)\/(start|end)([+-]\d+)?$/;

export interface AnchorRef {
  ref: string;
  /** `<clip>:w<n>`; `moment:<id>` for a moment. */
  word: string;
  /** The Script moment's id it holds to, instead of a word (T3.3). `clip` and `id` are then empty. */
  moment?: string;
  clip: string;
  id: string;
  edge: "start" | "end";
  frames: number;
}

/** An anchor as written, or null for none (or one that isn't one). */
export function parseAnchor(raw: string | undefined): AnchorRef | null {
  const m = PATTERN.exec((raw ?? "").trim());
  const held = m ? null : MOMENT.exec((raw ?? "").trim());
  if (held) return { ref: raw!.trim(), word: `moment:${held[1]}`, moment: held[1]!, clip: "", id: "", edge: held[2] as "start" | "end", frames: Number(held[3] ?? 0) };
  if (!m) return null;
  return { ref: raw!.trim(), word: `${m[1]}:${m[2]}`, clip: m[1]!, id: m[2]!, edge: m[3] as "start" | "end", frames: Number(m[4] ?? 0) };
}

export const anchorRef = (word: string, edge: "start" | "end", frames: number) => `${word}/${edge}${frames < 0 ? "-" : "+"}${Math.abs(frames)}`;

/** An anchor as written, before it's placed: what an element says, its landing still to be read (`anchors.ts`). */
export function unplaced(raw: string | undefined): AnchorState | undefined {
  const a = parseAnchor(raw);
  return a ? { ref: a.ref, word: a.word, ...(a.moment ? { moment: a.moment } : {}), edge: a.edge, frames: a.frames, text: null, at: null, flag: null } : undefined;
}
