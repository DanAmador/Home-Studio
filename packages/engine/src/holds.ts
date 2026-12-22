import type { Hold, HoldReason } from "@homestudio/contract/api";
import { Store, StoreError } from "./store";

const HOLDS = "queue/holds.json";

/**
 * Which producers are on hold (HomeStudio#9): switched on by the owner while working in Unity, or
 * put on by an Editor that answered `halted`. Kept in the store beside the queue's files, so a halt
 * outlasts a restart and is cleared only by the owner.
 */
export class Holds {
  private readonly holds = new Map<string, Hold>();
  private writes: Promise<void> = Promise.resolve();

  constructor(
    private readonly store: Store,
    private readonly emit: (producer: string, hold: Hold | null) => void,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** Reads the holds a previous engine left, for the producers this engine still has. */
  async load(producers: ReadonlySet<string>): Promise<void> {
    if (!this.store.exists()) return;
    const file = await this.store.readJson<{ version?: unknown; holds?: unknown }>(HOLDS);
    if (file === null) return;
    if (file.version !== 1 || !Array.isArray(file.holds)) {
      throw new StoreError(`${this.store.path(HOLDS)} isn't a version 1 holds file. Move it aside to start with no producer on hold.`);
    }
    for (const hold of file.holds as Hold[]) if (producers.has(hold.producer)) this.holds.set(hold.producer, hold);
  }

  get(producer: string): Hold | null {
    return this.holds.get(producer) ?? null;
  }

  isHeld(producer: string): boolean {
    return this.holds.has(producer);
  }

  /** Puts the producer on hold. A halt replaces the owner's switch, so its reason shows; the owner's switch never hides a halt. */
  set(producer: string, reason: HoldReason, detail: string | null): Hold {
    const before = this.holds.get(producer);
    if (before && (before.reason === reason || before.reason === "halted")) return before;
    const hold: Hold = { producer, reason, detail, since: this.now().toISOString() };
    this.holds.set(producer, hold);
    this.changed(producer, hold);
    return hold;
  }

  /** Takes the producer off hold, whatever put it there. */
  clear(producer: string): void {
    if (!this.holds.delete(producer)) return;
    this.changed(producer, null);
  }

  /** Resolves once every change so far is written down. */
  flush(): Promise<void> {
    return this.writes;
  }

  private changed(producer: string, hold: Hold | null): void {
    const holds = [...this.holds.values()];
    this.writes = this.writes.then(() => this.store.writeJson(HOLDS, { version: 1, holds })).catch(() => undefined);
    this.emit(producer, hold);
  }
}
