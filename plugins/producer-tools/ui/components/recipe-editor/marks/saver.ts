import type { Mark } from "./model";

/**
 * One shot's marks between the page and the store: read once, edited at once on the page, saved
 * when editing pauses. Edits stay "dirty" until a save of them succeeds, so a failed save (on the
 * page or on leaving the shot) keeps them and says so. Plain TypeScript, so its races are tested
 * without a browser; `useShotMarks` puts it in React.
 */

export interface SaverState {
  /** What the page shows: the store's marks, with any edits on top. */
  marks: Mark[];
  /** The store's marks have been read, so an edit can't replace ones not yet read. */
  loaded: boolean;
  loading: boolean;
  /** Why the store's marks couldn't be read. Edits stay off until they can. */
  loadError: string | null;
  /** Edits the store doesn't have yet. */
  dirty: boolean;
  saving: boolean;
  /** Why the last save failed. The edits are still here, and `retry` sends them again. */
  saveError: string | null;
}

export interface SaverIo {
  load: () => Promise<Mark[]>;
  /** Replaces the shot's marks; answers what the store kept. */
  save: (marks: Mark[]) => Promise<Mark[]>;
  /** An error in words. */
  explain: (error: unknown) => string;
  /** How long editing pauses before a save. */
  delay?: number;
}

export class MarksSaver {
  state: SaverState = { marks: [], loaded: false, loading: false, loadError: null, dirty: false, saving: false, saveError: null };
  private listeners = new Set<() => void>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** Counts edits, so a save knows whether it saved the latest. */
  private edits = 0;
  /** A save was asked for while one was in flight: send again when it lands. */
  private again = false;
  private inFlight: Promise<void> | null = null;

  constructor(private readonly io: SaverIo) {}

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private set(patch: Partial<SaverState>): void {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((l) => l());
  }

  /** Reads the store's marks, unless edits are waiting: those win until they are saved. */
  async load(): Promise<void> {
    if (this.state.dirty || this.state.loading) return;
    this.set({ loading: true, loadError: null });
    try {
      const marks = await this.io.load();
      // An edit can't have happened (edits wait for `loaded`), unless this is a reload of a loaded shot.
      if (!this.state.dirty) this.set({ marks, loaded: true, loading: false });
      else this.set({ loading: false });
    } catch (error) {
      this.set({ loading: false, loadError: this.io.explain(error) });
    }
  }

  /** Shows the marks at once and saves them once editing pauses. False, and nothing changes, until the store's marks are read. */
  edit(marks: Mark[]): boolean {
    if (!this.state.loaded) return false;
    this.edits++;
    this.set({ marks, dirty: true });
    this.cancelTimer();
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, this.io.delay ?? 600);
    return true;
  }

  /** Saves what is waiting now. Resolves once the store has the latest edits, or the save failed (see `saveError`). */
  flush(): Promise<void> {
    this.cancelTimer();
    if (!this.state.dirty) return this.inFlight ?? Promise.resolve();
    if (this.inFlight) {
      this.again = true;
      return this.inFlight;
    }
    this.inFlight = this.write().finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  /** Sends the edits again after a failed save. */
  retry(): Promise<void> {
    return this.flush();
  }

  private async write(): Promise<void> {
    for (;;) {
      this.again = false;
      const edit = this.edits;
      this.set({ saving: true });
      try {
        await this.io.save(this.state.marks);
        // Clean only if nothing was edited while it saved; otherwise the newer edits still need a save.
        this.set({ saving: false, saveError: null, dirty: edit !== this.edits });
      } catch (error) {
        this.set({ saving: false, saveError: this.io.explain(error) });
        return;
      }
      if (!this.again && !(this.state.dirty && this.timer === null)) return;
      this.cancelTimer();
    }
  }

  private cancelTimer(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }
}

/** Each shot's saver, for as long as the page is open: leaving a shot doesn't drop its unsaved edits. */
const savers = new Map<string, MarksSaver>();
const registryListeners = new Set<() => void>();

export function saverFor(key: string, io: () => SaverIo): MarksSaver {
  let saver = savers.get(key);
  if (!saver) {
    saver = new MarksSaver(io());
    saver.subscribe(() => registryListeners.forEach((l) => l()));
    savers.set(key, saver);
  }
  return saver;
}

/** The shots whose marks couldn't be saved, so the page can say so wherever you are. */
export const failedSaves = (): [string, MarksSaver][] => [...savers].filter(([, s]) => s.state.dirty && s.state.saveError !== null);
export const anyUnsaved = (): boolean => [...savers.values()].some((s) => s.state.dirty);
export const subscribeSavers = (listener: () => void): (() => void) => {
  registryListeners.add(listener);
  return () => registryListeners.delete(listener);
};
