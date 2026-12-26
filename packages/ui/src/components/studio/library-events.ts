import { createContext } from "react";
import type { CatalogKind } from "@homestudio/contract/catalog";
import type { LibraryTab, MediaFilter } from "./library";

/** Add ▾ asking for what lives in the library (footage, sound, a component): the library opens on that tab, unfolded, and on the kind asked for. */
const OPEN_LIBRARY = "homestudio:open-library";

/** What one `openLibrary` asks for: the tab, which kind Media shows when it is Media's, and, in HyperFrames' registry, whether its blocks or its components. */
interface Asked {
  tab: LibraryTab;
  media?: MediaFilter;
  item?: CatalogKind;
}

/** What was asked for while the library was folded (not mounted): it opens on it. */
let pending: Asked | null = null;

/** Opens the library, unfolded, on `tab`, on one kind of Media, and on blocks or components where that is what was asked for. */
export function openLibrary(tab: LibraryTab, media?: MediaFilter, item?: CatalogKind) {
  pending = { tab, ...(media ? { media } : {}), ...(item ? { item } : {}) };
  window.dispatchEvent(new CustomEvent<Asked>(OPEN_LIBRARY, { detail: pending }));
}

/** The tab asked for and not yet shown, once: what a library opening now starts on. */
export function takeAskedTab(): LibraryTab | null {
  const tab = pending?.tab ?? null;
  if (!pending?.media && !pending?.item) pending = null;
  return tab;
}

/** The kind of Media asked for and not yet shown, once: what a library opening now starts on. */
export function takeAskedMedia(): MediaFilter | null {
  const media = pending?.media ?? null;
  if (!pending?.item) pending = null;
  return media;
}

/** Whether HyperFrames' blocks or its components were asked for, once: what its list opens on. */
export function takeAskedItem(): CatalogKind | null {
  const item = pending?.item ?? null;
  pending = null;
  return item;
}

/** Calls `run` with the tab, the kind of Media and the kind of registry item each `openLibrary` asks for; gives back how to stop. */
export function onOpenLibrary(run: (tab: LibraryTab, media?: MediaFilter, item?: CatalogKind) => void): () => void {
  const heard = (e: Event) => {
    const asked = (e as CustomEvent<Asked>).detail;
    run(asked.tab, asked.media, asked.item);
  };
  // A library already open shows it now; one still folded takes it as it opens (`takeAskedTab`).
  window.addEventListener(OPEN_LIBRARY, heard);
  return () => window.removeEventListener(OPEN_LIBRARY, heard);
}

/** Whether the library's panel shows beside its tabs. The shell keeps it (its column is that much wider); the open tab, pressed again, folds it. */
export interface LibraryFolding {
  open: boolean;
  setOpen: (open: boolean) => void;
}
export const LibraryFold = createContext<LibraryFolding>({ open: true, setOpen: () => {} });
