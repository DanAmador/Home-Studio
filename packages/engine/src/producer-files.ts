import { stat as statFile } from "node:fs/promises";
import type { CaseRef, Mark, ReviewFlag, SavedValues } from "@homestudio/contract/api";
import type { Experiment } from "@homestudio/contract";
import { pinnedHere, type ShotActions } from "./action-events";
import { parseExperiment, SHOT_SEGMENT } from "./experiments";
import { MarksError, parseMarks } from "./marks";
import type { ShotContext } from "./shots";
import { Store, StoreError } from "./store";

type Kept = Record<string, "kept" | "dropped">;

/** What a review.json says, whatever is in it: shot ids named kept or dropped. Anything else is a shot that is new. */
function flagsIn(value: unknown): Kept {
  const flags: Kept = {};
  if (typeof value !== "object" || value === null || Array.isArray(value)) return flags;
  for (const [shot, flag] of Object.entries(value)) if (flag === "kept" || flag === "dropped") flags[shot] = flag;
  return flags;
}

/** Where a shot's marks are kept. A shot in an experiment (`exp/case`) gets a file in a folder of the experiment's name. */
const marksFile = (producer: string, shot: string) => `producers/${producer}/marks/${shot}.json`;

/** Where a case's marks are kept: those pinned to an event, which every shot of the case shows (ADR 0004); a take's, per clip. */
const caseMarksFile = (producer: string, ref: CaseRef) => `producers/${producer}/case-marks/${ref.experiment}/${ref.case}${ref.clip ? `/${ref.clip}` : ""}.json`;

/** The case a shot was filmed from, and every shot of it there is (the asked one among them), newest first. */
export interface ShotCase {
  case: CaseRef;
  shots: string[];
}

/** Which case a shot belongs to, or null for a shot of none (`shot-case.ts` answers it from the shots folder). */
export type CaseOfShot = (producer: string, shot: string) => Promise<ShotCase | null>;

/** A web shot's actions, read off its manifest and data track, or null for a shot with none. */
export type ActionsOfShot = (producer: string, shot: string) => Promise<ShotActions | null>;

const onEvent = (m: Mark) => m.pin.type === "event";
const counted = (n: number) => (n === 1 ? "1 mark" : `${n} marks`);

/**
 * What the store holds for one producer: its shots' review flags and marks, and the experiments HomeStudio
 * wrote for it. Reads never create the store and never fail a listing; a write refuses a file it
 * can't read rather than overwrite it.
 */
export class ProducerFiles {
  /** Review changes go one at a time: each reads the file its predecessor wrote, so none loses another's flag. */
  private reviews: Promise<unknown> = Promise.resolve();
  /** Marks saves go one at a time too, so a quick second save never lands before the first. */
  private markSaves: Promise<unknown> = Promise.resolve();
  /** And saved values, so two quick saves of different names both land. */
  private valueSaves: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly store: Store,
    /** Which case a shot belongs to; without it every mark stays with its shot. */
    private readonly caseOfShot: CaseOfShot = async () => null,
    /** A shot's actions, which a mark pinned to an action is placed by (HomeStudio#90); without it pins are read as saved. */
    private readonly actionsOfShot: ActionsOfShot = async () => null,
  ) {}

  /** review.json: shot id → kept or dropped. A shot it doesn't name is new. `{}` for a file that can't be read. */
  async review(producer: string): Promise<Kept> {
    try {
      return flagsIn(await this.store.readJson(`producers/${producer}/review.json`));
    } catch {
      return {};
    }
  }

  /** Sets a shot's flag and commits it. `new` takes the shot out of the file: a new shot isn't written down. */
  setReview(producer: string, shot: string, flag: ReviewFlag): Promise<void> {
    const run = this.reviews.then(async () => {
      const rel = `producers/${producer}/review.json`;
      const current = await this.store.readJson<unknown>(rel);
      if (current !== null && (typeof current !== "object" || Array.isArray(current))) {
        throw new StoreError(`${this.store.path(rel)} isn't a JSON object of review flags.`);
      }
      const flags = flagsIn(current);
      if (flag === "new") delete flags[shot];
      else flags[shot] = flag;
      const sorted = Object.fromEntries(Object.keys(flags).sort().map((id) => [id, flags[id]]));
      await this.store.ensureProducer(producer);
      await this.store.writeJson(rel, sorted);
    });
    this.reviews = run.catch(() => undefined);
    return run;
  }

  /**
   * A shot's marks: its own pinned to a frame or a range, then its case's pinned to an event (ADR
   * 0004), so a newer shot of the case shows them. None when nothing is saved yet. A file that isn't a
   * list of marks throws StoreError: the page says so, and `saveMarks` won't overwrite it.
   *
   * Marks saved before marks moved to the case all sit in their shot's file. Until the case has a file
   * of its own they are read where they are: the shot's own as they were, in their order, then the
   * event marks of the case's other shots, newest shot first, each id once. Reading never writes.
   *
   * A mark pinned to an action comes named as this shot names the action (`action-events.ts`): by its
   * verb and who, or by its words on a shot filmed before; one pinned by words the app no longer says is
   * found through the case's film that said them.
   */
  async marks(producer: string, shot: string): Promise<Mark[]> {
    const kase = await this.caseOfShot(producer, shot);
    const marks = await this.savedMarks(producer, shot, kase);
    const others = (kase?.shots ?? []).filter((s) => s !== shot);
    const actionsOf = (s: string) => this.actionsOfShot(producer, s).catch(() => null);
    return pinnedHere(marks, () => actionsOf(shot), () => Promise.all(others.map(actionsOf)));
  }

  private async savedMarks(producer: string, shot: string, kase: ShotCase | null): Promise<Mark[]> {
    const own = await this.marksIn(marksFile(producer, shot));
    if (!kase) return own ?? [];
    const ofCase = await this.marksIn(caseMarksFile(producer, kase.case));
    if (ofCase) return [...(own ?? []).filter((m) => !onEvent(m)), ...ofCase];
    const marks = [...(own ?? [])];
    const seen = new Set(marks.map((m) => m.id));
    for (const other of kase.shots.filter((s) => s !== shot)) {
      const theirs = await this.marksIn(marksFile(producer, other)).catch(() => null);
      for (const m of (theirs ?? []).filter(onEvent)) {
        if (seen.has(m.id)) continue;
        seen.add(m.id);
        marks.push(m);
      }
    }
    return marks;
  }

  /** The case a shot's event marks belong to, or null for a shot of none. */
  async caseOf(producer: string, shot: string): Promise<CaseRef | null> {
    return (await this.caseOfShot(producer, shot))?.case ?? null;
  }

  /**
   * Replaces a shot's marks and commits them: those pinned to a frame or a range in the shot's file,
   * those pinned to an event in its case's (a shot of no case keeps them all). Takes them as sent,
   * already checked by `parseMarks`.
   */
  saveMarks(producer: string, shot: string, marks: Mark[]): Promise<void> {
    const run = this.markSaves.then(async () => {
      // Refuses a file it can't read rather than overwrite it.
      await this.marksIn(marksFile(producer, shot));
      const kase = await this.caseOfShot(producer, shot);
      if (kase) await this.marksIn(caseMarksFile(producer, kase.case));
      await this.store.ensureProducer(producer);
      const own = kase ? marks.filter((m) => !onEvent(m)) : marks;
      if (kase) {
        const ofCase = marks.filter(onEvent);
        await this.store.writeJson(caseMarksFile(producer, kase.case), { marks: ofCase });
      }
      await this.store.writeJson(marksFile(producer, shot), { marks: own });
    });
    this.markSaves = run.catch(() => undefined);
    return run;
  }

  /** The marks in one file, or null when there's no file. */
  private async marksIn(rel: string): Promise<Mark[] | null> {
    const value = await this.store.readJson<unknown>(rel);
    if (value === null) return null;
    try {
      if (typeof value !== "object" || Array.isArray(value)) throw new MarksError("it isn't a JSON object with a list of marks.");
      return parseMarks((value as { marks?: unknown }).marks);
    } catch (error) {
      if (error instanceof MarksError) throw new StoreError(`${this.store.path(rel)} can't be read as marks: ${error.message}`);
      throw error;
    }
  }

  private readonly experimentFiles = new Map<string, { sig: string; experiment: Experiment }>();

  /** The experiments HomeStudio wrote for this producer, by name. A file that isn't a valid experiment is left out: the browser still groups by folder. */
  async experiments(producer: string): Promise<Map<string, Experiment>> {
    return new Map([...(await this.experimentsSeen(producer))].map(([name, experiment]) => [name, structuredClone(experiment)]));
  }

  /**
   * The experiments as `experiments` reads them, not copied: for a read that only looks (a shot's case, a scene's
   * linked footage), which must never change them. Asks made while one read of the folder is under way share it
   * (a composition's read asks once per scene), unless an experiment was saved since that read began.
   */
  experimentsSeen(producer: string): Promise<ReadonlyMap<string, Readonly<Experiment>>> {
    const key = `${this.experimentSaves}\0${producer}`;
    let reading = this.experimentReads.get(key);
    if (!reading) {
      reading = this.readExperiments(producer);
      this.experimentReads.set(key, reading);
      void reading.finally(() => this.experimentReads.delete(key));
    }
    return reading;
  }

  private readonly experimentReads = new Map<string, Promise<Map<string, Experiment>>>();
  /** Experiments saved through here, so a read that began before a save isn't shared after it. */
  private experimentSaves = 0;

  private async readExperiments(producer: string): Promise<Map<string, Experiment>> {
    const dir = `producers/${producer}/experiments`;
    const found = new Map<string, Experiment>();
    for (const file of await this.store.list(dir)) {
      const name = file.endsWith(".json") ? file.slice(0, -".json".length) : null;
      if (name === null || !SHOT_SEGMENT.test(name)) continue;
      const rel = `${dir}/${file}`;
      try {
        // Each file is read and checked once per identity (inode, mtime, size): every shot's marks ask for all of them.
        const stat = await statFile(this.store.path(rel));
        const sig = `${stat.ino}:${stat.mtimeMs}:${stat.size}`;
        let kept = this.experimentFiles.get(rel);
        if (kept?.sig !== sig) {
          kept = { sig, experiment: parseExperiment(await this.store.readJson(rel)) };
          this.experimentFiles.set(rel, kept);
        }
        found.set(name, kept.experiment);
      } catch {
        /* not JSON, or not an experiment: skipped */
        this.experimentFiles.delete(rel);
      }
    }
    return found;
  }

  async saveExperiment(producer: string, name: string, experiment: Experiment): Promise<void> {
    // `experiments()` reads only names a shot folder can have, so any other would be saved and never found.
    if (!SHOT_SEGMENT.test(name)) throw new StoreError(`"${name}" can't name an experiment: use lowercase letters, digits and single dashes.`);
    await this.store.ensureProducer(producer);
    this.experimentSaves += 1;
    try {
      await this.store.writeJson(`producers/${producer}/experiments/${name}.json`, experiment);
    } finally {
      this.experimentSaves += 1;
    }
  }

  /** Saved values, by value type then name. `{}` for none; a file that can't be read throws StoreError, so a save won't overwrite it. */
  async values(producer: string): Promise<SavedValues> {
    const rel = `producers/${producer}/values.json`;
    const value = await this.store.readJson<unknown>(rel);
    if (value === null) return {};
    const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
    if (!isObject(value) || !Object.values(value).every(isObject)) throw new StoreError(`${this.store.path(rel)} isn't a JSON object of value types, each of named values.`);
    return value as SavedValues;
  }

  /** Saves a value under its type and name, replacing one of that name, and commits it. `undefined` takes it out. */
  saveValue(producer: string, type: string, name: string, value: unknown): Promise<SavedValues> {
    const run = this.valueSaves.then(async () => {
      const values = await this.values(producer);
      const ofType = { ...values[type] };
      if (value === undefined) delete ofType[name];
      else ofType[name] = value;
      if (Object.keys(ofType).length) values[type] = Object.fromEntries(Object.keys(ofType).sort().map((k) => [k, ofType[k]]));
      else delete values[type];
      await this.store.ensureProducer(producer);
      await this.store.writeJson(`producers/${producer}/values.json`, values);
      return values;
    });
    this.valueSaves = run.catch(() => undefined);
    return run;
  }

  /** What `scanShots`, `readShotSummary` and `readShotDetail` need of the store. */
  async context(producer: string): Promise<ShotContext> {
    const [review, experiments] = await Promise.all([this.review(producer), this.experiments(producer)]);
    return { review, experiments };
  }
}
