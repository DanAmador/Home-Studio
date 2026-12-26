/**
 * The rows of the timeline that can be locked, and the rows above and the text row hidden besides (editor-by-hand 842).
 * The composition's root says them (`data-hs-locked`, `data-hs-hidden`, names apart by spaces), so Undo takes them back.
 */

/** The main row, a row above it, the text row, or sound track `a<n>`. */
export type RowName = "main" | "above1" | "above2" | "above3" | "text" | `a${number}`;

/** The rows locked and hidden; either absent when none is. */
export interface RowSettings {
  locked?: RowName[];
  hidden?: RowName[];
}

export const ROW_NAME = /^(main|above[1-3]|text|a[1-9]\d?)$/;
/** The rows with an eye: a sound row has mute and solo, and the main row is the video. */
export const canHide = (row: RowName): boolean => row === "text" || row.startsWith("above");
/** The row a clip is on, by its row above (none: the main one). */
export const clipRow = (row: number | undefined): RowName => (row ? (`above${row}` as RowName) : "main");
/** A row as a sentence names it. */
export const rowTitle = (row: RowName): string => (row === "main" ? "the main row" : row === "text" ? "the text row" : row.startsWith("above") ? `row Above ${row.slice(5)}` : `row A${row.slice(1)}`);

/** What a root's attributes say of its rows. */
export function readRows(root: Readonly<Record<string, string>> | undefined): RowSettings {
  const names = (value: string | undefined) => (value ?? "").split(/\s+/).filter((n): n is RowName => ROW_NAME.test(n));
  const [locked, hidden] = [names(root?.["data-hs-locked"]), names(root?.["data-hs-hidden"])];
  return { ...(locked.length ? { locked } : {}), ...(hidden.length ? { hidden } : {}) };
}

/** What a change of a locked row is refused with. */
export const lockedWords = (row: RowName): string => `${rowTitle(row).replace(/^./, (c) => c.toUpperCase())} is locked`;
