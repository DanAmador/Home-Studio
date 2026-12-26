import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { mkdir, readdir, rm } from "node:fs/promises";
import path from "node:path";
import { type Above, keepAbove, spansWithAbove } from "@homestudio/contract/scenes";
import { openComposition } from "@hyperframes/sdk";
import type { RecipeSpec } from "@homestudio/contract";
import type { CaseRef, CompositionDetail, CompositionRole, CompositionFormat, CompositionSource, Mark, SceneAlternative, Transcript, TranscriptState } from "@homestudio/contract/api";
import type { ResolvedProducer } from "../config";
import { linkedOriginal } from "../library";
import type { ProducerFiles } from "../producer-files";
import type { RefRoots } from "../refs";
import { MADE, type Store } from "../store";
import { type EditBy, editing, Edits } from "./edits";
import { type Look, lookAt } from "./look";
import type { Copied } from "./paste";
import { formatId } from "./project";
import type { Transcriber } from "./transcript";

/**
 * A composition's record and its folder in the store. `composition.json` notes the exact shots it was
 * made from, where a brought-in one came from, and the formats it renders in besides its own; its HTML
 * is the truth for everything else. `CompositionFolders` is how every other part of a composition
 * reads and writes its files, one change at a time; `Edits` keeps each change for Undo and in its log.
 */

/**
 * The comment an edit is being made for (HomeStudio#113), set for the length of a request that names one
 * (`answers`): every change made in it says so in the composition's edit log, which that comment's
 * `answeredBy` is read from.
 */
export const answering = new AsyncLocalStorage<string>();

/** Why a composition request can't be done, for whoever asked: a 404, a 409 or a 400. */
export class CompositionError extends Error {
  constructor(
    readonly status: 400 | 404 | 409,
    message: string,
  ) {
    super(message);
    this.name = "CompositionError";
  }
}

/** What was asked for needs models that aren't on this computer, and nothing is fetched unasked (857): `message` says so in words. */
export class ModelNeeded extends CompositionError {
  constructor(
    readonly models: string[],
    message: string,
  ) {
    super(409, message);
    this.name = "ModelNeeded";
  }
}

export interface ShotRecord {
  slot: string;
  producer: string;
  shot: string;
  recipe: string | null;
  seconds: number;
  fps: number;
  width: number;
  height: number;
  filmedAt: string | null;
  /** Of the shot's marks when they were copied in as cues, to tell when they've changed since. */
  marksHash: string;
  /** The case it was filmed from, once saved, so a missing shot is filmed again from it (HomeStudio#47). */
  case?: CaseRef | null;
  /** The producer's shot its footage is now, once another film of its case was put in; `shot` until then. */
  played?: string;
  /** The library recording it plays (`<folder>/<file>`), when it plays one (HomeStudio#112): no producer, no shot, and `footage` seconds of it. */
  recording?: string;
  footage?: number;
  /** The composition it plays, when it is one put inside this (HomeStudio#115): `footage` is then that composition's length when last followed. */
  composition?: string;
  /** The root id of the scene it plays, when its shot is a scene (`scene-shots.ts`): its file is a wrapper holding that scene by reference. */
  scene?: string;
  /**
   * An authored scene (`authored.ts`): its file is HyperFrames HTML written for this composition alone, with no
   * producer and no shot; or, adopted from a brought-in project (`adopt`), its producer and the shot it plays, the
   * project's own copy of it (`shots/<shot>/`, `.hyper/shots/<shot>.js`), read as a brought-in project's are.
   */
  authored?: boolean;
  /**
   * A holding scene's scenes, in order (scenes made of scenes): its file `compositions/<slot>.html` hosts
   * them end to end, the way `index.html` hosts the top level. It plays nothing of its own, and its
   * `seconds` is theirs together. Slots stay unique across the whole tree.
   */
  scenes?: ShotRecord[];
  /** A leaf of producer footage: the films it can play, by reference, the one it was made with first. Choosing one sets `playing`; nothing is overwritten. */
  alternatives?: SceneAlternative[];
  /** Which of `alternatives` plays; 0 when absent. */
  playing?: number;
}

/** A clip in a row above the main one: a recording's, playing alone. */
export type AboveRecord = ShotRecord & Above;

/**
 * The film a scene plays and the case it comes from: its playing alternative, else the shot it was made
 * from (or the film of its case put in since, `played`). What its marks, a refilm and the Script read.
 */
export function playingOfRecord(s: ShotRecord): { producer: string; shot: string; case: CaseRef | null } {
  const chosen = s.alternatives?.[s.playing ?? 0];
  if (chosen) return { producer: chosen.producer, shot: chosen.shot, case: chosen.case };
  return { producer: s.producer, shot: s.played ?? s.shot, case: s.case ?? null };
}

/** A brought-in project's shot (`shots/<shot>/`), with the case it was filmed from. */
export interface FootageRecord {
  shot: string;
  media: "clip" | "still" | "scene";
  case: CaseRef | null;
}

export interface CompositionRecord {
  version: 1;
  name: string;
  createdAt: string;
  shots: ShotRecord[];
  /** The clips in the rows above the main one, each over the clip of `shots` it starts on; absent when there are none. */
  above?: AboveRecord[];
  /** A project brought in from a producer's folder as it was: HomeStudio plays and renders it, and doesn't edit it. */
  source?: CompositionSource;
  /** A brought-in project's shots, once its cases are saved. */
  footage?: FootageRecord[];
  /** Where a brought-in project came from, once adopted (`adopt`): HomeStudio's own since, its scenes authored. */
  adopted?: CompositionSource;
  /** What it is in its project: show, film or copy. Stored when it is made; an older one is worked out on read (`role.ts`). */
  role?: CompositionRole;
  /** The shapes it renders in besides its own (ADR 0003). Its own is `index.html`'s, and always first. */
  formats?: CompositionFormat[];
  /** The languages it keeps words in (ADR 0008), its own first; unsaid while it speaks only its own (`<html lang>`). */
  languages?: string[];
}

export const r3 = (n: number) => Math.round(n * 1000) / 1000;

export const hashOf = (marks: Mark[]) => createHash("sha1").update(JSON.stringify(marks)).digest("hex").slice(0, 12);

/** Its root's size, as `index.html` says it. */
export function sizeOf(html: string): { width: number; height: number } {
  const root = /<[a-zA-Z][^<>]*\bdata-composition-id="[^"]*"[^<>]*>/.exec(html)?.[0] ?? "";
  return { width: Number(/\bdata-width="(\d+)"/.exec(root)?.[1] ?? 1920), height: Number(/\bdata-height="(\d+)"/.exec(root)?.[1] ?? 1080) };
}

/** Its formats, its own first: `index.html`'s shape, then the others the record keeps. */
export function formatsOf(record: CompositionRecord, width: number, height: number): CompositionFormat[] {
  const own: CompositionFormat = { id: formatId(width, height), width, height };
  return [own, ...(record.formats ?? []).filter((f) => f.id !== own.id)];
}

/** Compositions' folders in the store (`compositions/<name>/`), their records, and the queue each one's edits wait in. */
export class CompositionFolders {
  /** Edits of one composition go one at a time, so two never read the same file and lose one another's change. */
  private queues = new Map<string, Promise<unknown>>();

  /** Sound files being transcribed or failed, by `<composition>/<file>` (HomeStudio#105); one runs at a time, after `transcribing`. */
  readonly transcripts = new Map<string, TranscriptState>();
  transcribing: Promise<unknown> = Promise.resolve();
  /** The jobs asked for by a sound edit (`transcribeVoices`), by `<composition>/<file>`: one whose clips all fall silent is stopped. */
  readonly hearing = new Map<string, AbortController>();
  /** What transcribes a voice; none, and nothing is transcribed. */
  transcriber: Transcriber | null = null;
  /** Told when a file's words need a model that isn't here, `asked` by a person or not. */
  waitsForModel: (models: string[], name: string, file: string, asked: boolean) => void = () => undefined;
  /** Told each time a file's transcript is queued, starts, is written or fails. */
  transcriptChanged: (name: string, file: string, state: TranscriptState) => void = () => undefined;
  /** Run once a file's words are written, before it's said to be done: what anchors and captions hold to them is placed again (HomeStudio#106). `before` is the words it had until now, if it had any. */
  afterWords: (name: string, file: string, before?: Transcript | null) => Promise<void> = async () => undefined;
  /**
   * Run before each change is recorded, in the composition's queue: places what is anchored to words,
   * and the captions, on the words as they are (HomeStudio#106), so the change and what follows from it
   * are one edit, and one undo. Then the clips above, each on a row with room; an edit `byHand` that leaves
   * one with none is taken back and refused.
   */
  settle: (name: string, byHand?: boolean) => Promise<unknown> = async () => undefined;
  /** Run before a change made on the page is recorded: its comments go with the footage they are on. */
  followComments: (name: string) => Promise<unknown> = async () => undefined;
  /** Run once a change is made, or undone: what holds the composition follows it (HomeStudio#115). */
  afterEdit: (name: string) => Promise<unknown> = async () => undefined;
  /** The compositions whose sound an edit changed and hasn't mixed again yet (`audio.mixIn`). */
  readonly unmixed = new Set<string>();
  /** What the last cut of each composition took, to paste (`paste.ts`): in memory, as a clipboard is. */
  readonly cuts = new Map<string, Copied>();
  /** Mixes the sound of one in `unmixed` again, for what plays: before a change is kept, once it is whole. */
  mix: (name: string) => Promise<unknown> = async () => undefined;
  /** The number of Claude's turn running on a composition, if one is: what an MCP tool's edit is told it belongs to. */
  turnOf: (name: string) => number | null = () => null;
  /** The scene ids taken in every tree the composition plays in (HomeStudio#115): a new scene's slot is none of them. */
  around: (name: string) => Promise<string[]> = async () => [];
  /** Run once a change is undone, in the composition's queue, before `afterEdit`: it follows what it holds as it is now. */
  restored: (name: string) => Promise<unknown> = async () => undefined;
  /** Told each time a sound file's beats are analysed, or the analysis fails: the Script's music moments moved on. */
  beatsChanged: (name: string, file: string) => void = () => undefined;
  /**
   * The recipe a shot's manifest names (`recipe`, its script's path or the recipe's name), as its producer
   * describes it: what the Script reads a shot's data-track events and timed settings by. Null when it's
   * unknown, and the Script reads the shot's brief alone.
   */
  recipeOf: (producer: string, recipe: unknown) => Promise<RecipeSpec | null> = async () => null;
  /**
   * The same recipe, waited for only briefly (a few hundred ms) when its producer isn't described yet: what a read of a
   * composition, a clip's swap candidates and a swap find it by, so none of them stalls on a game's Editor. Null when it
   * can't be told now: a clip then has no default sync moment and an unsaved case no recipe.
   */
  recipeOfNow: (producer: string, recipe: unknown) => Promise<RecipeSpec | null> = async () => null;
  /** Why a producer's shot is outdated, by its manifest's recipe and commit (`outdated.ts`), or null: what an authored scene's linked footage is told outdated by. */
  outdated: (producer: string, manifest: { recipe: string; commit: string }) => Promise<string | null> = async () => null;

  constructor(
    readonly store: Store,
    readonly producerOf: (id: string) => ResolvedProducer | null,
    readonly files: ProducerFiles,
    /** For the frames a brought-in project shows as pictures (`data-still="<shot>@<frame>"`). */
    readonly ffmpeg: string,
    /** What every change answers with: the composition as it reads once the change is made. */
    readonly read: (name: string) => Promise<CompositionDetail>,
  ) {}

  dir = (name: string) => `compositions/${name}`;

  /** Each composition's Undo and Redo, and its edit log. */
  readonly edits = new Edits((name) => this.folder(name), { turnOf: (name) => this.turnOf(name) });

  /** Where a composition's references point (ADR 0005): a producer's shots, the store's library, another composition's folder. */
  readonly refRoots: RefRoots = {
    shots: (producer) => this.producerOf(producer)?.shotsDir ?? null,
    library: () => this.store.path("library"),
    linked: (recording) => linkedOriginal(this.store.path("library"), recording),
    composition: (name) => (name === path.basename(name) && name !== ".." && name !== "." && name !== "" ? this.store.path(this.dir(name)) : null),
  };

  rel = (name: string, file: string) => `${this.dir(name)}/${file}`;

  /**
   * Runs `run` in the composition's queue. A change made behind the engine's back (Claude writing a file, an editor)
   * is an edit of its own first, unless `run` is what records it under its own name (`outside: false`).
   */
  one<T>(name: string, run: () => Promise<T>, options: { outside?: boolean } = {}): Promise<T> {
    const next = (this.queues.get(name) ?? Promise.resolve()).then(async () => {
      if (options.outside !== false && (await this.edits.stale(name).catch(() => false))) await this.edits.outside(name);
      try {
        return await run();
      } catch (error) {
        // What a refused edit left written plays as it is mixed.
        if (this.unmixed.has(name)) await this.mix(name).catch(() => undefined);
        throw error;
      }
    });
    this.queues.set(name, next.catch(() => undefined));
    return next;
  }

  /**
   * Makes a new composition under `name` with `make`, which fills its folder. The folder is taken
   * first, made where none is (an exclusive mkdir), so of two asking for one name at once one makes
   * it and the other is refused; and given back, gone, if `make` fails. `make` queues its own work:
   * a copy reads its source in the source's queue before it writes in its own, never one inside the other.
   */
  async claim<T>(name: string, make: () => Promise<T>): Promise<T> {
    const folder = this.store.path(this.dir(name));
    await mkdir(path.dirname(folder), { recursive: true });
    try {
      await mkdir(folder);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new CompositionError(409, `A composition "${name}" exists already.`);
      throw error;
    }
    try {
      return await make();
    } catch (error) {
      await rm(folder, { recursive: true, force: true });
      throw error;
    }
  }

  /** The folders under `compositions/`: each one a composition, if it holds a `composition.json`. */
  async folders(): Promise<string[]> {
    try {
      return (await readdir(this.store.path("compositions"), { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name);
    } catch {
      return [];
    }
  }

  async record(name: string): Promise<CompositionRecord> {
    const record = await this.store.readJson<CompositionRecord>(this.rel(name, "composition.json"));
    if (!record) throw new CompositionError(404, `No composition "${name}".`);
    return record;
  }

  /** The record of a composition HomeStudio may edit: one it made, not one brought in from a producer. */
  async writable(name: string): Promise<CompositionRecord> {
    const record = await this.record(name);
    if (record.source) {
      throw new CompositionError(409, `"${name}" was brought in from ${record.source.producer}'s ${record.source.path} as it was, so HomeStudio doesn't edit it until it is adopted.`);
    }
    return record;
  }

  /**
   * The record of a composition HomeStudio may add to (HomeStudio#106): one it made, or one brought in,
   * whose store copy takes a voice and other sound in its root, a caption host and anchors on its
   * elements. Its scenes and shots stay the producer's (`writable`); the producer's folder is never touched.
   */
  async extendable(name: string): Promise<CompositionRecord> {
    return this.record(name);
  }

  /**
   * A change to a composition made: what is anchored to words placed again first (`settle`), then the change kept for Undo and in
   * the log; `follow` keeps it as a change the engine made on its own, which Undo passes over (as a change matching `FOLLOWS` is).
   */
  async edit(name: string, message: string, options: { by?: EditBy; follow?: boolean } = {}): Promise<void> {
    // What the engine does on its own has nobody to refuse it to.
    await this.settle(name, !options.follow && options.by !== "engine" && !FOLLOWS.test(message));
    await this.mixed(name);
    await this.keep(name, message, options.by, options.follow);
    await this.afterEdit(name);
  }

  /**
   * A change made (`edit`), then the composition as it reads after it: the change kept first, so the history the
   * read says is the change's, then read beside what follows it (`afterEdit`), since reading writes nothing, and
   * answered once both are done. A change that fails to be kept fails the change. The page's edits take the comments
   * with the footage they are on (`followComments`); an agent's leave them where they are.
   */
  async editRead(name: string, message: string): Promise<CompositionDetail> {
    await this.settle(name, true);
    await this.mixed(name);
    if ((editing.getStore()?.by ?? "studio") === "studio") await this.followComments(name);
    await this.keep(name, message);
    const reading = this.read(name);
    const landing = this.afterEdit(name);
    // Read to the end before the change answers, either way: the next change of the composition waits for this one.
    await Promise.allSettled([landing, reading]);
    await landing;
    return reading;
  }

  /** What an edit did to the sound mixed. A sound that can't be read refuses the edit, which is then taken back whole. */
  private async mixed(name: string): Promise<void> {
    try {
      await this.mix(name);
    } catch (error) {
      await this.edits.takeBack(name);
      this.unmixed.delete(name);
      throw error;
    }
  }

  /** Keeps a change: its words without the composition's name (the log is the composition's), a follow as one. */
  private keep(name: string, message: string, by?: EditBy, follow = false) {
    const label = message.replace(/^Composition: [^,]+, /, "");
    return this.edits.record(name, label, { follow: follow || FOLLOWS.test(message), by, answers: answering.getStore() });
  }

  async ownSize(name: string): Promise<{ width: number; height: number }> {
    return sizeOf((await this.store.readText(this.rel(name, "index.html"))) ?? "");
  }

  /** The folder the engine serves a composition's files from. */
  folder(name: string): string {
    return this.store.path(this.dir(name));
  }

  async slotExists(name: string, slot: string): Promise<void> {
    const record = await this.writable(name);
    if (!record.shots.some((s) => s.slot === slot)) throw new CompositionError(404, `"${name}" has no shot "${slot}".`);
  }

  async openIndex(name: string) {
    return openComposition((await this.store.readText(this.rel(name, "index.html"))) ?? "");
  }

  /** The index opened only to be looked at (`look.ts`): what an edit that changes nothing in it reads it by. */
  async lookIndex(name: string): Promise<Look> {
    return lookAt((await this.store.readText(this.rel(name, "index.html"))) ?? "");
  }

  /**
   * The record written, each clip above put back over the clip of the main row it now starts on (`keepAbove`): here, so no
   * edit of the main row can leave one over a clip that is gone. One this edit put somewhere itself is left where it put it.
   */
  async writeRecord(name: string, record: CompositionRecord) {
    const file = this.rel(name, "composition.json");
    if (record.above?.length) {
      const was = await this.store.readJson<CompositionRecord>(file);
      const stayed = record.above.filter((a) => was?.above?.some((b) => b.slot === a.slot && b.over === a.over && b.at === a.at));
      if (was) keepAbove(spansWithAbove(was.shots, was.above), record.shots, stayed);
    } else delete record.above;
    await this.store.writeJson(file, record);
  }

  /** Stores made before compositions keep their copied files out of git too. */
  async ignoreCopies(): Promise<void> {
    await this.store.ignore("compositions/*/shots/");
    await this.store.ignore("compositions/*/.hyper/");
    await this.store.ignore(`compositions/*/${MADE}/`);
    await this.store.ignore("compositions/*/index.*.html");
    await this.store.ignore("compositions/*/audio/");
    // References are linked in only while a render or a check runs.
    await this.store.ignore("compositions/*/refs/");
  }

  /** What HyperFrames' studio code writes beside a composition's files stays out of git (ADR 0006); its manual edits and motion, which a render applies, are the composition's. */
  async ignoreStudio(): Promise<void> {
    for (const pattern of ["compositions/*/.hyperframes/*", "!compositions/*/.hyperframes/studio-manual-edits.json", "!compositions/*/.hyperframes/studio-motion.json", "compositions/*/.thumbnails/", "compositions/*/.transcode-cache/", "compositions/*/.waveform-cache/", "compositions/*/renders/"]) {
      await this.store.ignore(pattern);
    }
  }
}

/** A change that follows a composition inside this one (`, <slot> follows <inner>`, HomeStudio#115): made by the engine, so Undo passes over it. */
export const FOLLOWS = /^Composition: [^,]+, \S+ follows \S+$/;

/** The change an undo would take back: the newest of the composition's edits since the engine started that isn't a follow. */
export async function undoable(io: CompositionFolders, name: string): Promise<{ id: string; subject: string } | null> {
  await io.record(name);
  const top = io.edits.undoable(name);
  return top && { id: top.id, subject: top.label };
}

/** Takes back the composition's last change (see `undoable`): its files as they were before it. */
export function undo(io: CompositionFolders, name: string): Promise<{ composition: CompositionDetail; undid: string }> {
  return io.one(name, async () => {
    await io.record(name);
    const done = await io.edits.undo(name);
    await io.restored(name);
    await io.afterEdit(name);
    return { composition: await io.read(name), undid: done.label };
  });
}

/** The change a redo would bring back: what the last undo took back, while nothing has been edited since. */
export async function redoable(io: CompositionFolders, name: string): Promise<{ id: string; subject: string } | null> {
  await io.record(name);
  const top = io.edits.redoable(name);
  return top && { id: top.id, subject: top.label };
}

/** Brings back what the last undo took back (see `redoable`). */
export function redo(io: CompositionFolders, name: string): Promise<{ composition: CompositionDetail; redid: string }> {
  return io.one(name, async () => {
    await io.record(name);
    const done = await io.edits.redo(name);
    await io.restored(name);
    await io.afterEdit(name);
    return { composition: await io.read(name), redid: done.label };
  });
}

/**
 * Puts a composition back as it was before one of Claude's turns (T4.3): its edits from `before` to `after` undone
 * as one change, so Redo brings the turn back. Refused (409) when anything but a follow was edited after the turn,
 * or when the engine restarted since (Undo holds only what happened since it started).
 */
export function restoreTurn(io: CompositionFolders, name: string, turn: { before: string | null; after: string }, message: string): Promise<{ composition: CompositionDetail; sha: string | null }> {
  return io.one(name, async () => {
    await io.record(name);
    const done = await io.edits.undoTurn(name, turn.before, turn.after, message.replace(/^Composition: [^,]+, /, ""));
    await io.restored(name);
    await io.afterEdit(name);
    return { composition: await io.read(name), sha: done.id };
  });
}
