/**
 * HyperFrames' registry catalog as the engine reads it (`npx hyperframes catalog --json`): the blocks and
 * components the Media rail will show. This is not a producer's catalog (the entries a recipe's parameters
 * can name, `CatalogEntry`); it is HyperFrames' own, and it is read, never written.
 */

/** A block is a sub-composition with its own size and length; a component is an effect snippet pasted into a host. */
export type CatalogKind = "block" | "component";

/** A picture of a block playing, hosted by HyperFrames. Some items have a video and no poster, some a poster and no video. */
export interface CatalogPreview {
  video?: string;
  poster?: string;
}

/**
 * One item of the catalog. A component declares no `dimensions`, and none of the 238 read on 2026-10-23
 * declared a `duration` either: both belong to a block.
 */
export interface CatalogItem {
  /** The registry's name for it, the one `hyperframes add` takes, such as `ai-chat-reveal`. */
  name: string;
  type: CatalogKind;
  title: string;
  description: string;
  tags: string[];
  dimensions?: { width: number; height: number };
  /** Seconds, a block's own. */
  duration?: number;
  preview?: CatalogPreview;
}

/** What `GET /api/hyperframes/catalog` is asked: every field narrows, none is required. */
export interface CatalogQuery {
  /** Words, all of which an item must have somewhere in its name, title, tags or description. */
  q?: string;
  /** One tag an item must carry, whole and case-insensitive. */
  tag?: string;
  type?: CatalogKind;
}

/** The answer: what matched, best first (the catalog's own order when there are no words), and how many items the whole catalog holds. */
export interface CatalogSearch {
  items: CatalogItem[];
  total: number;
}
