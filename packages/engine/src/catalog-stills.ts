import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { scratchDir } from "./scratch";
import { copyGsapTo } from "./offline";
import path from "node:path";
import type { CatalogItem } from "@homestudio/contract/catalog";
import { Catalog } from "./catalog";
import { hyperframesSnapshot } from "./compositions/check";
import { picture } from "./media";
import type { AddItem } from "./hyperframes-items";
import { replaceFile } from "./replace-file";

/**
 * A picture of a block the registry has no picture of (HomeStudio#135). Measured on 2026-10-23 against the pinned
 * CLI (0.8.106): of the registry's 210 blocks, 80 carry no preview at all and 36 a video with no poster, and a
 * block is a sub-composition, so it can be installed in a folder of its own, put on a root and snapshotted: 3.0 to
 * 3.9 s warm (one of twelve took 4.9), ten to eleven seconds for the first run on a cold start, and 1 s of that is
 * `add`. Twelve blocks were taken and all twelve are recognisable, which a still of an effect is not: a component
 * is mostly a snippet pasted over a host of the owner's, so it has no picture to take, and the 136 whole-page
 * components that do came out as a title on black about as often as not. So only blocks are taken.
 *
 * Where and when are the two things that decide it. The owner picks a block before it is installed, so a picture
 * taken when it is installed arrives after the choice it was for; and one taken in a composition of his would put
 * the block's files in it. So it is taken in a throwaway folder, only when the rail shows the tile (`ask`), one at
 * a time so the machine films and renders beside it, and kept in the engine's cache beside the library's
 * thumbnails: it is derived, can be made again from the pinned CLI, and is never a change of a composition, so it
 * is neither history nor the store's. A tile that scrolled away stops asking, and what nobody asked for lately is
 * dropped from the queue, so scrolling past two hundred tiles costs the ones that were looked at.
 */

/** What a tile is told: its picture is there, is being made, or could not be made (and is not asked for again until the engine restarts). */
export type StillState = "ready" | "making" | "none";

/** Takes the picture of one block into `out`, a JPEG. Tests hand `Stills` another, so none of them runs the CLI. */
export type MakeStill = (item: CatalogItem, out: string) => Promise<void>;

/** A request nobody has repeated for this long is not one a tile is still waiting on. */
const STALE_MS = 10_000;
/** The moments of a block tried, as shares of its length: a block that begins on an empty frame is tried again later. */
const MOMENTS = [0.4, 0.75];
/** A 1080p frame of a dark card is 20 to 30 KB as PNG and an empty one is 8 to 10 KB, so under this is taken for an empty frame. */
const EMPTY_BYTES = 12_000;
/** Most of the tile's room is 60 px high; 320 keeps it sharp at twice the density and a picture at about 15 KB. */
const SIDE = 320;

export class Stills {
  private readonly asked = new Map<string, number>();
  private running: string | null = null;
  private readonly failed = new Set<string>();

  constructor(
    private readonly dir: string,
    private readonly catalog: Catalog,
    private readonly make: MakeStill,
    private readonly now: () => number = Date.now,
  ) {}

  /** Where the picture of a block is, whether it has been made or not. */
  file(name: string): string {
    return path.join(this.dir, `${name}.jpg`);
  }

  /** The block as the registry has it, or null for an item that is not a block or is not there: a component is never given a picture. */
  private async block(name: string): Promise<CatalogItem | null> {
    const item = (await this.catalog.all()).find((i) => i.name === name);
    return item?.type === "block" ? item : null;
  }

  /** Whether the block has a picture now. */
  async has(name: string): Promise<boolean> {
    return (await this.block(name)) !== null && (await stat(this.file(name)).then((s) => s.size > 0, () => false));
  }

  /**
   * What a tile that is on screen asks, again each time it looks: the picture if there is one, else it is queued, the
   * most recently asked first. Null for an item that is not a block.
   */
  async ask(name: string): Promise<StillState | null> {
    if (!(await this.block(name))) return null;
    if (await this.has(name)) return "ready";
    if (this.failed.has(name)) return "none";
    // The one being made is waited for, not made twice.
    if (this.running !== name) this.asked.set(name, this.now());
    void this.pump();
    return "making";
  }

  /** One at a time, the one asked about last first, and none that nobody asked about lately. */
  private async pump(): Promise<void> {
    if (this.running) return;
    const at = this.now();
    for (const [name, when] of this.asked) if (at - when > STALE_MS) this.asked.delete(name);
    const next = [...this.asked].sort((a, b) => b[1] - a[1])[0]?.[0];
    if (!next) return;
    this.asked.delete(next);
    this.running = next;
    try {
      const item = await this.block(next);
      if (!item) throw new Error("not a block");
      await mkdir(this.dir, { recursive: true });
      const staged = `${this.file(next)}.${process.pid}.tmp`;
      await this.make(item, staged);
      await replaceFile(staged, this.file(next));
    } catch {
      this.failed.add(next);
    } finally {
      this.running = null;
      void this.pump();
    }
  }
}

/**
 * The real one: the block installed by `add` in a folder of its own, put at the start of a root the size of the
 * block, and snapshotted at 40% of its length (75% if that frame is empty), then written as a JPEG by sharp.
 */
export function stillOfBlock(add: AddItem): MakeStill {
  return async (item, out) => {
    const folder = await scratchDir("still");
    try {
      const installed = await add(folder, item.name);
      const written = installed.written.find((f) => f.endsWith(".html"));
      if (!written) throw new Error(`${item.name} wrote no page.`);
      const page = await readFile(path.join(folder, written), "utf8");
      const id = /data-composition-id="([^"]+)"/.exec(page)?.[1] ?? item.name;
      const { width, height } = item.dimensions ?? { width: 1920, height: 1080 };
      const seconds = item.duration && item.duration > 0 ? item.duration : 6;
      const host = `<div data-composition-id="${id}" data-composition-src="${written}" data-start="0" data-duration="${seconds}" data-width="${width}" data-height="${height}" data-track-index="0"></div>`;
      await copyGsapTo(folder);
      await writeFile(
        path.join(folder, "index.html"),
        `<!doctype html><html><head><meta charset="utf-8"></head><body><div id="root" data-composition-id="main" data-start="0" data-width="${width}" data-height="${height}" data-duration="${seconds}">${host}</div><script src="gsap.min.js"></script><script>window.__timelines=window.__timelines||{};window.__timelines["main"]=gsap.timeline({paused:true});</script></body></html>`,
      );
      let best: { file: string; bytes: number } | null = null;
      for (const share of MOMENTS) {
        const shots = path.join(folder, `shots-${share}`);
        await hyperframesSnapshot(folder, [Math.round(seconds * share * 100) / 100], shots);
        const frame = (await readdir(shots)).find((f) => /^frame-.*\.png$/.test(f));
        if (!frame) continue;
        const bytes = (await stat(path.join(shots, frame))).size;
        if (!best || bytes > best.bytes) best = { file: path.join(shots, frame), bytes };
        if (bytes >= EMPTY_BYTES) break;
      }
      if (!best) throw new Error(`The snapshot of ${item.name} wrote no frame.`);
      try {
        await picture(best.file, out, { within: SIDE, quality: 75 });
      } catch (error) {
        throw new Error(`The picture of ${item.name} could not be written: ${error instanceof Error ? error.message : String(error)}`);
      }
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  };
}
