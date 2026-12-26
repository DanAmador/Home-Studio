import { readdir } from "node:fs/promises";
import path from "node:path";
import { mapLimit } from "../map-limit";
import { hostMedia } from "../media";
import { Remembered } from "../remembered";
import { type VoiceWordsAnswer, voiceWordsIn } from "./voice-words";
import type { CameraAction, RecipeSpec } from "@homestudio/contract";
import type { AddAlternative, ChooseAlternative, FootageCandidates, GroupScenes, LinkedChoice, LinkedFootage, ProjectTake, SceneChoices, SwapAnswer, SwapFootage, CompositionDelivery, CompositionDeliveryEdit, SentVideo } from "@homestudio/contract/api";
import type { CommentEdit, CommentWho, LiftClips, LowerClips, MoveAbove, PasteItems, RemoveItems, NewComment, AudioClipEdit, AudioPeaks, AudioTrackEdit, CaptionEdit, CaseRef, SetAnchor, WordCut, WordEdit, ClipCopyEdit, ElementTimes, SetRow, NewAudioClip, NarrationBrief, Transcript, TranscriptState, CompositionAboutEdit, CompositionDetail, CompositionFormat, CutRecut, CutRange, CompositionSource, CompositionSummary, Cue, CueElementCopy, CueElementEdit, FramingEdit, FramingScene, NewComposition, RangeCut, RecordingSpan, SceneData, SceneSplit, SceneVariables, SoundSplit, SetSceneJoint } from "@homestudio/contract/api";
import type { CompositionLines, LineEdit, Script, StudioState } from "@homestudio/contract/api";
import type { ResolvedProducer } from "../config";
import type { Where } from "./timeline";
import type { ProducerFiles } from "../producer-files";
import { clearLeftoverRefs, linkRefs, playsBroughtIn, REFS, resolveRef } from "../refs";
import type { Library } from "../library";
import type { Store } from "../store";
import * as about from "./about";
import * as delivery from "./delivery";
import * as alternatives from "./alternatives";
import * as anchors from "./anchors";
import * as audio from "./audio";
import * as broughtIn from "./brought-in";
import * as comments from "./comments";
import * as detail from "./detail";
import * as elements from "./elements";
import { followSpeakers, type FollowAnswer, type FollowOptions, refollowRange, shiftFraming } from "./follow-speakers";
import { planShotsIn, type PlanAnswer, type PlanOptions } from "./plan-shots";
import { Studies, whoSaidIn, type WhoSaidAnswer, type WhoSaidOptions, type WhoSaidTools } from "./who-said";
import { freshOldRuntime, makeTracksContinuous } from "./continuous";
import * as footage from "./footage";
import * as group from "./group";
import * as linkedFootage from "./linked-footage";
import * as formats from "./formats";
import * as languages from "./languages";
import * as nesting from "./nesting";
import * as pasting from "./paste";
import * as player from "./player";
import * as range from "./range";
import * as record from "./record";
import * as recordingFilm from "./recording-film";
import * as recordings from "./recordings";
import * as retime from "./retime";
import * as recutting from "./recut";
import * as cutRanges from "./ranges";
import { CompositionError, CompositionFolders } from "./record";
import * as sceneLength from "./scene-length";
import * as swap from "./swap";
import * as texts from "./texts";
import * as transcript from "./transcript";
import * as scenes from "./scenes";
import { scenesToLink } from "./scene-link";
import * as script from "./script";
import * as variables from "./variables";
import * as wordCut from "./word-cut";
import * as authored from "./authored";
import { StudioBridge, type StudioRenders } from "./studio-bridge";
import type { EditBy, EditEntry } from "./edits";

export { CompositionError } from "./record";
export { startsOf } from "./root";
import { canHide, ROW_NAME, type RowName, rowTitle } from "@homestudio/contract/rows";
import { mountOverlay, type NewOverlay, removeOverlay, syncHosts } from "./root";

/**
 * Compositions in the store (issue #30): each is a HyperFrames project at `compositions/<name>/`, and
 * its HTML is the truth. HomeStudio edits it through `@hyperframes/sdk`, as HyperFrames Studio and
 * Sonnet do, so whatever they add survives HomeStudio's edits. `composition.json` notes only the exact
 * shots it was made from. The shots' files are copied in and never swapped.
 *
 * This class is the one interface the engine's routes, MCP tools and agent jobs use. Each part of a
 * composition is a module of its own beside it, all reading and writing through one `CompositionFolders`,
 * whose queue keeps a composition's edits one at a time:
 * - `record.ts`: `composition.json`, the folder, the queue, and undo;
 * - `root.ts`: `index.html`'s scene hosts and their timing, and the home of the root's own elements;
 * - `scenes.ts`, `scene-length.ts`, `elements.ts`, `variables.ts`: a scene, its length, its cues, its variables;
 * - `audio.ts`: its sound, HyperFrames `<audio>` in its root on tracks that are audio buses (HomeStudio#103);
 * - `transcript.ts`: a voice's words, from Parakeet through sherpa-onnx, and the narration brief (HomeStudio#105);
 * - `retime.ts`: a scene's head, speed and split, the scenes' order, and cues moved together (HomeStudio#102);
 * - `anchors.ts`, `captions.ts`: what is held to a voice's words, placed again before every change is
 *   recorded, and the captions made from the words (HomeStudio#106);
 * - `formats.ts`, `footage.ts`, `brought-in.ts`: formats and framing, footage and passes, brought-in projects;
 * - `comments.ts`: what needs changing, pinned to a span of it, kept in its folder (HomeStudio#113);
 * - `about.ts`: what it's for (title, about, language, meta), in its index.html's head;
 * - `detail.ts`: the composition as the page shows it.
 */
export class Compositions {
  private readonly io: CompositionFolders;
  private readonly listedKept: detail.ListedKept = new Remembered();
  private readonly shipsKept = new Remembered<Record<string, string>>();

  constructor(
    store: Store,
    producerOf: (id: string) => ResolvedProducer | null,
    files: ProducerFiles,
    /** For the frames a brought-in project shows as pictures (`data-still="<shot>@<frame>"`). */
    ffmpeg = hostMedia().ffmpeg,
  ) {
    this.io = new CompositionFolders(store, producerOf, files, ffmpeg, (name) => detail.read(this.io, name));
    this.io.mix = (name) => audio.mixIn(this.io, name);
    this.io.settle = async (name, byHand = false) => {
      await anchors.settle(this.io, name);
      await scenes.seatAbove(this.io, name, byHand);
      await texts.partTexts(this.io, name);
      await scenes.copyThree(this.io, name);
    };
    // A composition inside another (HomeStudio#115): what holds it follows each change, and an undone one too.
    this.io.followComments = (name) => comments.followEdit(this.io, name);
    this.io.afterEdit = (name) => nesting.propagate(this.io, name, (holder) => this.followed(holder));
    // After an Undo or a Redo: what it holds followed, then each scene's footage data put back to the film its record plays.
    this.io.restored = async (name) => {
      await nesting.follow(this.io, name);
      await alternatives.afterRestore(this.io, name);
    };
    this.io.around = (name) => nesting.idsAround(this.io, name);
    // A file's words written: what holds to them, and the captions, placed as a change of its own.
    // The owner's word edits laid again on the new words (HomeStudio#73), then what holds to them placed: one change.
    // Anchors and caption overrides naming its words move to their new ids first (HomeStudio#194).
    this.io.afterWords = (name, file, before) =>
      this.io.one(name, async () => {
        const { lost, ids } = await transcript.keepEdits(this.io, name, file, before);
        await anchors.remapWords(this.io, name, file, ids);
        // Words that land after the voice was stacked still say the language (420).
        const made = await transcript.readMade(this.io, name, file).catch(() => null);
        if (made) await languages.speakWords(this.io, name, made.words.map((w) => w.text));
        await this.io.edit(name, `Composition: ${name}, placed on ${file}'s words${lost ? `; ${lost} word ${lost === 1 ? "edit" : "edits"} not found again` : ""}`, { by: "engine" });
      });
  }

  // The list, and a composition as the page shows it (`detail.ts`).

  /** Each with its project (gig-stress-test 347): its own, else its footage's library folder's, else its producer's. */
  async list(): Promise<CompositionSummary[]> {
    return (await this.listed()).map((c) => c.summary);
  }

  /** The list with what else the lists need of each (its cuts, its takes, its authored scenes), kept in memory until its files change (781). */
  listed(): Promise<detail.Listed[]> {
    return detail.listed(this.io, this.listedKept, async (folder) => (this.library ? (await this.library.folderBinding(folder)).project : null));
  }

  /** The filmed takes a listed composition plays, each with whether its clip is there now. */
  takes(listed: detail.Listed): Promise<ProjectTake[]> {
    return detail.takesNow(this.io, listed);
  }

  /** What a listed composition's scenes play now, as a render's lineage compares it: its newest edit, and the cases its scenes name. */
  async sceneFootage(listed: detail.Listed): Promise<{ head: string | null; slots: Map<string, LinkedFootage[]> }> {
    const [head, slots] = await Promise.all([this.io.edits.head(listed.summary.name), detail.sceneFootage(this.io, listed)]);
    return { head, slots };
  }

  read(name: string): Promise<CompositionDetail> {
    return detail.read(this.io, name);
  }


  // What it's for: its title, about, language and meta, in its index.html (`about.ts`).

  setAbout(name: string, edit: CompositionAboutEdit): Promise<CompositionDetail> {
    return about.setAbout(this.io, name, edit);
  }

  /** Moves it into a project (`meta:project`), or (null) takes the one it names off: one change Undo takes back. */
  setProject(name: string, project: string | null): Promise<CompositionDetail> {
    return about.setProject(this.io, name, project);
  }


  // What it goes out as, and which of its renders goes (`delivery.ts`).

  delivery(name: string): Promise<CompositionDelivery> {
    return delivery.of(this.io, name);
  }

  setDelivery(name: string, edit: CompositionDeliveryEdit): Promise<CompositionDelivery> {
    return delivery.set(this.io, name, edit);
  }

  /**
   * Adds videos to what has been sent. It goes through the composition's own queue, the one `setDelivery` writes
   * in, so an upload landing while the owner edits the delivery loses neither; a queue of any other instance
   * would not know of the write.
   */
  appendSent(name: string, videos: SentVideo[]): Promise<CompositionDelivery> {
    return delivery.appendSent(this.io, name, videos);
  }

  /** What each of these compositions ships, by name then format: what the exports list marks its renders with. */
  async ships(names: string[]): Promise<Map<string, Record<string, string>>> {
    const read = await mapLimit(names, 16, async (name) => {
      const ships = await this.shipsKept.get(name, async (notes) => {
        await notes.file(this.io.store.path(this.io.rel(name, delivery.FILE)));
        return (await delivery.read(this.io, name)).ships;
      });
      return [name, ships] as const;
    });
    this.shipsKept.only(new Set(names));
    return new Map(read.filter(([, ships]) => Object.keys(ships).length > 0));
  }


  // Its folder and history (`record.ts`).

  folder(name: string): string {
    return this.io.folder(name);
  }

  /** The real file a reference names (`refs/…`, decoded), held in its own root, or null (ADR 0005). */
  resolveRef(ref: string): Promise<string | null> {
    return resolveRef(this.io.refRoots, ref);
  }

  /** Links what a composition's folder refers to into its `refs/` for the length of one run (a render, which has them as the folder's `own`, or a check); answers what takes the links out. */
  async linkRefs(folder: string, own = false): Promise<() => Promise<void>> {
    await this.films(path.basename(folder));
    // A composition it holds may have been given its first 3D scene since this one last changed.
    await scenes.copyThree(this.io, path.basename(folder));
    return linkRefs(folder, this.io.refRoots, own);
  }

  /**
   * Whether a composition was made here, not brought in from elsewhere (`import`, adopted since or not), and so was all it plays: each one it
   * holds (in its `refs/composition/` while a run has it linked), and each scene, also one that came by way of a recipe.
   */
  async madeHere(name: string): Promise<boolean> {
    const folder = this.io.folder(name);
    const held = await readdir(path.join(folder, REFS, "composition")).catch(() => [] as string[]);
    const records = await Promise.all([...new Set([name, ...held])].map((n) => this.io.record(n).catch(() => null)));
    return records.every((r) => r !== null && !r.source && !r.adopted) && !(await playsBroughtIn(folder));
  }

  /**
   * A composition's scenes that play a library recording made to load the recording's film (`recording-film.ts`): done before
   * anything plays, renders or checks it, so a scene made before the film was shared is corrected by the first of them. It
   * never fails what asked: a scene left as it was plays as it did.
   */
  private films(name: string): Promise<void> {
    return this.library ? recordingFilm.settleFilms(this.io, this.library, name).catch(() => undefined) : Promise.resolve();
  }

  /** Its captions made again from the words when the way they are made changed (`anchors.settleCaptions`): before it plays or renders. It never fails what asked. */
  private captions(name: string): Promise<void> {
    return anchors.settleCaptions(this.io, name).catch(() => undefined);
  }

  /** Takes out the links (and the copies of other compositions' scene files) a run that never ended left in any composition's `refs/`: called as the engine starts, when no run holds any (HomeStudio#116). */
  clearLeftoverRefs(): Promise<void> {
    return clearLeftoverRefs(this.io.store.path("compositions"), this.io.refRoots);
  }

  /** The inspector's bridge, once made: its writes not yet recorded are recorded before an Undo or a Redo. */
  private bridge: StudioBridge | null = null;

  /** HyperFrames' studio API over the compositions' folders (ADR 0006), for its inspector in the studio; `changed` hears each change it commits. */
  studioBridge(changed: (name: string) => void, quietMs?: number, renders?: StudioRenders): StudioBridge {
    this.bridge = new StudioBridge(this.io, changed, quietMs, renders);
    return this.bridge;
  }

  /** What `run` edits of the composition is one change, one Undo and one Redo, called `label` (a cut made of many scenes). */
  asOneChange<T>(name: string, label: string, run: () => Promise<T>): Promise<T> {
    return this.io.edits.bundle(name, label, run);
  }

  undoable(name: string): Promise<{ id: string; subject: string } | null> {
    return record.undoable(this.io, name);
  }

  /** Takes back the last change; an inspector's edit still in its quiet pause is committed first, so it's the one taken back rather than lost. */
  async undo(name: string): Promise<{ composition: CompositionDetail; undid: string }> {
    await this.bridge?.flush(name);
    return record.undo(this.io, name);
  }

  redoable(name: string): Promise<{ id: string; subject: string } | null> {
    return record.redoable(this.io, name);
  }

  async redo(name: string): Promise<{ composition: CompositionDetail; redid: string }> {
    await this.bridge?.flush(name);
    return record.redo(this.io, name);
  }

  /**
   * Keeps what was written straight into a composition's files (by Claude's turn, an agent's job) as one edit under
   * `label`, in its queue: its words placed again first, and what holds it following it after. Null when nothing changed.
   */
  outside(name: string, label: string, by: EditBy): Promise<EditEntry | null> {
    return this.io.one(
      name,
      async () => {
        await this.io.settle(name);
        await this.io.mix(name);
        const kept = await this.io.edits.outside(name, label, by);
        if (kept) await this.io.afterEdit(name);
        return kept;
      },
      { outside: false },
    );
  }

  /** The composition's newest edit in its log, or null when it has none. */
  async editHead(name: string): Promise<{ id: string; label: string } | null> {
    const last = (await this.io.edits.log(name)).at(-1);
    return last ? { id: last.id, label: last.label } : null;
  }

  /** The composition's edit log, oldest first. */
  editLog(name: string): Promise<EditEntry[]> {
    return this.io.edits.log(name);
  }

  /** Tells edits made by a tool which of Claude's turns they belong to. */
  set turnOf(turnOf: (name: string) => number | null) {
    this.io.turnOf = turnOf;
  }

  /** Puts it back as it was before one of Claude's turns, as one change (T4.3); see `record.restoreTurn`. */
  restoreTurn(name: string, turn: { before: string | null; after: string }, message: string): Promise<{ composition: CompositionDetail; sha: string | null }> {
    return record.restoreTurn(this.io, name, turn, message);
  }


  // Its scenes as its record keeps them, and the whole composition made or copied (`scenes.ts`).

  /**
   * Saves as cases the shots a composition plays without one (ADR 0002, HomeStudio#91), answering once
   * they're noted. The engine sets it, since it asks the producers for their recipes. Unset, shots are added uncased.
   */
  savesCases: ((name: string) => Promise<unknown>) | null = null;

  /** Called right after a non-copy composition is created (618), before returning to the caller. */
  onCreated: ((detail: CompositionDetail, request: NewComposition) => Promise<CompositionDetail>) | null = null;

  /** Made with shots, each one's case saved. */
  async create(request: NewComposition): Promise<CompositionDetail> {
    const made = await this.withCases(await scenes.create(this.io, request));
    return this.onCreated && request.role !== "copy" ? this.onCreated(made, request) : made;
  }

  /** Each shot added is saved as a case of `<composition>-<recipe>`; one whose producer can't say its recipe now stays uncased. */
  async addShots(name: string, shots: { producer: string; shot: string }[], spans?: NewComposition["spans"], within?: string): Promise<CompositionDetail> {
    return this.withCases(await scenes.addShots(this.io, name, shots, spans, within));
  }

  private async withCases(made: CompositionDetail): Promise<CompositionDetail> {
    // Its cases saved, and its scenes given their case's values as variables (spec Goal 16), unless every one has both.
    if (!this.savesCases || made.source || (made.footage.every((f) => f.case || !f.producer) && scenesToLink(made, new Map()).length === 0)) return made;
    try {
      await this.savesCases(made.name);
      return await this.read(made.name);
    } catch {
      return made;
    }
  }

  /** The library of recordings (HomeStudio#112), set by the engine. */
  library: Library | null = null;

  /** A library recording put on the composition as a scene by reference; its voice, if it has one, on a voice track with its words (`recordings.ts`). */
  async addRecording(name: string, recording: string, within?: string, span?: RecordingSpan, called?: string): Promise<CompositionDetail> {
    const library = this.library;
    if (!library) throw new CompositionError(409, "This engine has no library.");
    // Words the library is hearing now are handed over when it's done, not heard twice.
    const hearing = library.isHearing(recording);
    const added = await recordings.addRecording(this.io, library, name, recording, within, span, called);
    if (!added.voice || added.voice.words) return added.composition;
    if (hearing) {
      this.handOver(name, added.voice.file, recording, library, added.voice.window);
      return this.read(name);
    }
    return this.voiced(name, Promise.resolve(added.composition));
  }

  /** Library recordings put in at a place as one change (`recordings.ts`); their words as `addRecording`'s. */
  async addRecordings(name: string, add: recordings.RecordingsToAdd): Promise<CompositionDetail> {
    const library = this.library;
    if (!library) throw new CompositionError(409, "This engine has no library.");
    const hearing = new Set(add.recordings.map((r) => r.recording).filter((r) => library.isHearing(r)));
    const { composition, voices } = await recordings.addRecordings(this.io, library, name, add);
    const wordless = new Map(voices.flatMap((v) => (v.words ? [] : [[v.file, v]])));
    if (wordless.size === 0) return composition;
    for (const v of wordless.values()) if (hearing.has(v.recording)) this.handOver(name, v.file, v.recording, library, v.window);
    return this.voiced(name, this.read(name));
  }

  /** A voice file whose words the library is hearing: it says so now, takes the words when they're made (placed on them as hearing a voice does), and hears them itself if the library couldn't. */
  private handOver(name: string, file: string, recording: string, library: Library, window?: RecordingSpan): void {
    const key = `${name}/${file}`;
    const set = (state: TranscriptState | null) => {
      if (state) this.io.transcripts.set(key, state);
      else this.io.transcripts.delete(key);
      this.io.transcriptChanged(name, file, state ?? { state: "done" });
    };
    set({ state: "queued", since: new Date().toISOString() });
    void library.whenHeard(recording).then(async (heard) => {
      try {
        const before = heard ? await transcript.readMade(this.io, name, file).catch(() => null) : null;
        if (heard) await recordings.takeWords(this.io, library, name, file, recording, window);
        set(null);
        if (heard) await this.io.afterWords(name, file, before);
        else transcript.transcribe(this.io, name, file, false);
      } catch {
        set(null);
        transcript.transcribe(this.io, name, file, false);
      }
    });
  }

  /** Where a clip let out past the sound it kept gets the rest of it. */
  private get voices(): recordings.VoiceSource {
    return { library: this.library, hear: (name, file, recording, library, window) => this.handOver(name, file, recording, library, window) };
  }

  /** The compositions whose scenes play a recording (`<folder>/<file>`). */
  playingRecording(recording: string): Promise<string[]> {
    return recordings.playing(this.io, recording);
  }

  /** Told of each composition that followed a change to one inside it (HomeStudio#115), so the page showing it reads it again. */
  followed: (name: string) => void = () => undefined;

  /** Another composition put inside this one as a scene at its end, by reference (`nesting.ts`, HomeStudio#115). */
  addComposition(name: string, inner: string, within?: string): Promise<CompositionDetail> {
    return nesting.addComposition(this.io, name, inner, within);
  }

  /**
   * The document the studio's player plays: a root as it is, or with every level inlined when it holds another composition (`player.ts`).
   * `html` is its root, or its `format`'s, as read before the films and captions settled: read again when settling wrote the root
   * (a caption host moved over the scenes, gig-stress-test 325), so the first play after it is the new one.
   */
  async playerDocument(name: string, html: string, format?: string): Promise<string> {
    const before = await this.io.store.readText(this.io.rel(name, "index.html"));
    await this.films(name);
    await this.captions(name);
    await scenes.copyThree(this.io, name);
    const after = await this.io.store.readText(this.io.rel(name, "index.html"));
    if (after !== null && after !== before) html = format ? ((await this.formatRoot(name, format).catch(() => null))?.html ?? html) : after;
    return (await player.holdsAnother(this.io, name)) ? player.inlinedDocument(this.io, name, html) : html;
  }

  /** What the studio shows now, set by the engine: whether it is editing a composition from inside another. */
  studio: () => StudioState = () => ({ open: false });

  /** Where a composition plays (the timeline's `heldIn`), and the studio's target and path when it is editing this one from inside another (HomeStudio#115). */
  async where(name: string): Promise<Where> {
    const state = this.studio();
    const inside = state.open && state.target === name ? { target: name, path: state.path ?? [state.composition] } : {};
    return { heldIn: await nesting.placesOf(this.io, name), ...inside };
  }

  /** Where a composition plays inside others, one level up: each holder's scene and its span there. */
  placesOf(name: string): Promise<{ composition: string; slot: string; start: number; end: number }[]> {
    return nesting.placesOf(this.io, name);
  }

  freeSlotFor(name: string, base: string): Promise<string> {
    return scenes.freeSlotFor(this.io, name, base);
  }

  addCaseScene(name: string, scene: { slot: string; producer: string; recipe: string; case: CaseRef; seconds: number; variables?: Omit<SceneVariables, "slot"> }): Promise<CompositionDetail> {
    return scenes.addCaseScene(this.io, name, scene);
  }

  // Authored scenes (`authored.ts`): HTML written for this composition, linted and committed as one change each.
  addAuthored(name: string, scene: authored.NewAuthoredScene, within?: string): Promise<CompositionDetail> {
    return authored.addAuthored(this.io, name, scene, within);
  }

  sceneHtml(name: string, slot: string): ReturnType<typeof authored.readHtml> {
    return authored.readHtml(this.io, name, slot);
  }

  editSceneHtml(name: string, slot: string, change: { html?: string; edits?: authored.SceneEdit[] }): Promise<CompositionDetail> {
    return authored.editHtml(this.io, name, slot, change);
  }

  /**
   * A change made by writing into the composition's folder with a tool of its own (HomeStudio#120: HyperFrames'
   * `add`): `write` runs in the composition's queue, in its folder, and whatever files it wrote or changed are
   * kept as one change Undo takes back, the same `editRead` every other write of a composition goes through.
   * Refused for a composition HomeStudio doesn't edit (one brought in as it was). `write` answers what it wants
   * handed back beside the composition as it reads after the change. `place` is the authored scene's own step
   * (`authored.placeAuthored`, in the same queue and without its commit), so a file written here can be put on the
   * cut in the same change (HomeStudio#121); `edit` is the authored scene's rewrite (`authored.rewriteHtml`, likewise),
   * so a file written here can be merged into a scene in the same change (HomeStudio#122); `mount` is the
   * overlay's (`root.mountOverlay`), so a block installed here can be put over a scene in the same change
   * (HomeStudio#144), and `unmount` takes one off (`root.removeOverlay`).
   */
  writeInFolder<T>(
    name: string,
    label: string,
    write: (
      folder: string,
      place: (scene: authored.NewAuthoredScene, within?: string) => Promise<void>,
      edit: (slot: string, next: (html: string) => string | Promise<string>) => Promise<void>,
      mount: (slot: string, overlay: NewOverlay) => Promise<{ slot: string; over: string; start: number; seconds: number }>,
      unmount: (id: string) => Promise<void>,
    ) => Promise<T>,
  ): Promise<{ result: T; composition: CompositionDetail }> {
    return this.io.one(name, async () => {
      await this.io.writable(name);
      const result = await write(
        this.io.folder(name),
        (scene, within) => authored.placeAuthored(this.io, name, scene, within),
        (slot, next) => authored.rewriteHtml(this.io, name, slot, next),
        (slot, overlay) => mountOverlay(this.io, name, slot, overlay),
        (id) => removeOverlay(this.io, name, id),
      );
      return { result, composition: await this.io.editRead(name, `Composition: ${name}, ${label}`) };
    });
  }

  /** "Make it a recipe", the composition's half: the recipe written into the scenes producer's folder, then the scene made its case's. */
  sceneRecipe(name: string, slot: string, producerFolder: string, recipe: string): Promise<{ seconds: number }> {
    return authored.writeRecipe(this.io, name, slot, producerFolder, recipe);
  }

  authoredToCase(name: string, slot: string, scene: { producer: string; recipe: string; case: CaseRef }): Promise<CompositionDetail> {
    return authored.toCaseScene(this.io, name, slot, scene);
  }

  setClipCopy(name: string, slot: string, edit: ClipCopyEdit): Promise<CompositionDetail> {
    return scenes.setClipCopy(this.io, name, slot, edit);
  }

  removeShot(name: string, slot: string): Promise<CompositionDetail> {
    return scenes.removeItems(this.io, name, { slots: [slot] });
  }

  /** Scenes, sounds and cue elements deleted together, or cut to be pasted: one change. */
  removeItems(name: string, items: RemoveItems): Promise<CompositionDetail> {
    return items.cut ? pasting.cutItems(this.io, name, items) : scenes.removeItems(this.io, name, items);
  }

  /** Clips of the main row put in a row above it: one change. */
  liftClips(name: string, clips: LiftClips): Promise<CompositionDetail> {
    return scenes.liftClips(this.io, name, clips);
  }

  /** Clips of the rows above put back in the main row: one change. */
  lowerClips(name: string, clips: LowerClips): Promise<CompositionDetail> {
    return scenes.lowerClips(this.io, name, clips);
  }

  /** Clips of the rows above put at another moment or in other rows: one change. */
  moveAbove(name: string, clips: MoveAbove): Promise<CompositionDetail> {
    return scenes.moveAbove(this.io, name, clips);
  }

  /** Copies of clips, sounds and cue elements put in, from this composition or another (`paste.ts`): one change. */
  pasteItems(name: string, items: PasteItems): Promise<CompositionDetail> {
    return this.voiced(name, pasting.pasteItems(this.io, name, items));
  }

  moveShot(name: string, slot: string, to: number): Promise<CompositionDetail> {
    return scenes.moveShot(this.io, name, slot, to);
  }

  copy(name: string, to: string, width: number, height: number): Promise<CompositionDetail> {
    return scenes.copy(this.io, name, to, width, height);
  }

  /** Off the list, into the store's trash (`scenes.remove`). */
  remove(name: string, keepRenders = false): Promise<void> {
    return scenes.remove(this.io, name, keepRenders);
  }

  /** Today's cue runtime in a composition that has an older one, before HyperFrames checks its files. */
  freshOldRuntime(name: string): Promise<void> {
    return freshOldRuntime(this.io, name);
  }

  refreshRuntime(name: string): Promise<void> {
    return scenes.refreshRuntime(this.io, name);
  }


  // A scene against its footage: what it recorded, and how long the scene plays (`scene-length.ts`).

  sceneData(name: string, slot: string): Promise<SceneData> {
    return sceneLength.sceneData(this.io, name, slot);
  }

  /** A scene's data without its rows (what shows when it's picked), and its rows by column, when asked for. */
  sceneSummary(name: string, slot: string): Promise<sceneLength.SceneSummary> {
    return sceneLength.sceneSummary(this.io, name, slot);
  }

  sceneRows(name: string, slot: string, columns?: string[], presence?: boolean): Promise<sceneLength.SceneRows> {
    return sceneLength.sceneRows(this.io, name, slot, columns, presence);
  }

  setSceneLength(name: string, slot: string, seconds: number): Promise<CompositionDetail> {
    return this.voiced(name, sceneLength.setSceneLength(this.io, this.voices, name, slot, seconds));
  }


  // Retiming scenes on the timeline: head, speed, split, order, and cues moved together (`retime.ts`).

  /** A stacked cut's head trimmed is a recut, so its sound moves with its picture (gig-stress-test 332, audit F2). */
  async setHead(name: string, slot: string, head: number): Promise<CompositionDetail> {
    return (await recutting.headAsRecut(this.io, this, name, slot, head)) ?? this.voiced(name, retime.setHead(this.io, this.voices, name, slot, head));
  }

  setSpeed(name: string, slot: string, rate: number): Promise<CompositionDetail> {
    return retime.setSpeed(this.io, name, slot, rate);
  }

  splitScene(name: string, slot: string, { at, ...names }: SceneSplit): Promise<CompositionDetail> {
    return retime.splitScene(this.io, name, slot, at, names);
  }

  /** A cut cut again from its source, its span or an edge moved (`recut.ts`, gig-stress-test 332): one change. */
  recut(name: string, request: CutRecut): Promise<CompositionDetail> {
    return recutting.recut(this.io, this, name, request);
  }

  /** A source's cuts as ranges of it, in its `cuts.json` (`ranges.ts`, gig-stress-test 348). */
  ranges(name: string): Promise<CutRange[]> {
    return cutRanges.readRanges(this.io, name);
  }

  /** The show's seconds of words a cut is pinned to (`fromPin` at its start, `toPin` at its end), through the show's clips (544). */
  async pinnedSeconds(name: string, pins: { fromPin?: string; toPin?: string }): Promise<{ from?: number; to?: number }> {
    return cutRanges.pinnedSeconds(await cutRanges.cutBasis(this.io, name), name, pins);
  }

  /** The source's ranges changed by `change` as one edit, which Undo takes back. */
  changeRanges<T>(name: string, label: string | (() => string), change: (ranges: CutRange[]) => T | Promise<T>): Promise<T> {
    return cutRanges.changeRanges(this.io, name, label, change);
  }

  /** A range of the timeline taken out, picture and sound, everything after it closing up (`range.ts`). */
  cutRange(name: string, cut: RangeCut): Promise<CompositionDetail> {
    return range.cutRange(this.io, name, cut);
  }

  setOrder(name: string, slots: string[], within?: string): Promise<CompositionDetail> {
    return retime.setOrder(this.io, name, slots, within);
  }


  // Scenes made of scenes: neighbours grouped into one holding scene, and a holder's scenes lifted back out (`group.ts`).

  groupScenes(name: string, request: GroupScenes): Promise<CompositionDetail> {
    return group.groupScenes(this.io, name, request);
  }

  ungroupScene(name: string, slot: string): Promise<CompositionDetail> {
    return group.ungroupScene(this.io, name, slot);
  }

  setTimes(name: string, edits: ElementTimes["edits"]): Promise<CompositionDetail> {
    return retime.setTimes(this.io, name, edits);
  }


  // Its sound: audio clips on tracks in its root, the files dropped in, mutes, solos and ducking (`audio.ts`).

  addAudioFile(name: string, file: string, bytes: Buffer, place?: { track: number; start: number }): Promise<CompositionDetail> {
    return this.voiced(name, audio.addFile(this.io, name, file, bytes, place));
  }

  audioPeaks(name: string, file: string): Promise<AudioPeaks> {
    return audio.peaksOf(this.io, name, file);
  }

  addAudioClip(name: string, clip: NewAudioClip): Promise<CompositionDetail> {
    return this.voiced(name, audio.addClip(this.io, name, clip));
  }

  editAudioClip(name: string, id: string, change: AudioClipEdit): Promise<CompositionDetail> {
    return this.voiced(name, audio.editClip(this.io, name, id, change));
  }

  /** Words cut out of a voice clip: it's split round them, and what follows moves up (HomeStudio#106). */
  cutWords(name: string, id: string, cut: WordCut): Promise<CompositionDetail> {
    return wordCut.cutWords(this.io, name, id, cut);
  }

  removeAudioClip(name: string, id: string): Promise<CompositionDetail> {
    return scenes.removeItems(this.io, name, { sounds: [id] });
  }

  splitAudioClip(name: string, id: string, split: SoundSplit): Promise<CompositionDetail> {
    return audio.splitSound(this.io, name, id, split);
  }

  /** A sound linked to a scene, or with null unlinked. */
  linkAudioClip(name: string, id: string, clip: string | null): Promise<CompositionDetail> {
    return audio.linkClip(this.io, name, id, clip);
  }

  /** A row locked or hidden (`rows.ts`), said on the root: saved with the edit, one Undo. */
  setRow(name: string, row: string, change: SetRow): Promise<CompositionDetail> {
    return this.io.one(name, async () => {
      if (!ROW_NAME.test(row)) throw new CompositionError(404, `There is no row "${row}": main, above1 to above3, text, or a sound track as a1.`);
      if (change.hidden !== undefined && !canHide(row as RowName)) throw new CompositionError(400, "Only the rows above and the text row can be hidden; a sound track is muted instead.");
      const record = await this.io.writable(name);
      const doc = await this.io.openIndex(name);
      const root = doc.getRootElements()[0]!;
      for (const [attribute, on] of [["data-hs-locked", change.locked], ["data-hs-hidden", change.hidden]] as const) {
        if (on === undefined) continue;
        const rows = new Set((root.attributes[attribute] ?? "").split(" ").filter(Boolean));
        if (on) rows.add(row);
        else rows.delete(row);
        doc.setAttribute(root.id, attribute, rows.size ? [...rows].join(" ") : null);
      }
      await this.io.store.writeText(this.io.rel(name, "index.html"), doc.serialize());
      await syncHosts(this.io, name, record);
      const done = [change.locked === undefined ? "" : change.locked ? "locked" : "unlocked", change.hidden === undefined ? "" : change.hidden ? "hidden" : "shown"].filter(Boolean).join(" and ");
      return this.io.editRead(name, `Composition: ${name}, ${rowTitle(row as RowName)} ${done}`);
    });
  }

  editAudioTrack(name: string, n: number, change: AudioTrackEdit): Promise<CompositionDetail> {
    return this.voiced(name, audio.editTrack(this.io, name, n, change));
  }


  // A voice's words (`transcript.ts`, HomeStudio#105): each file a voice track plays transcribed once, by itself.

  /** What transcribes a voice (the engine's Parakeet through sherpa-onnx), and who hears each step. */
  /**
   * How a shot's recipe is found as its producer describes it, for the Script's data-track events and timed settings
   * (`recipeOf`), and with a short wait for a read of a composition, swap candidates and a swap (`recipeOfNow`; `recipeOf` when not given).
   */
  describeWith(recipeOf: (producer: string, recipe: unknown) => Promise<RecipeSpec | null>, recipeOfNow?: (producer: string, recipe: unknown) => Promise<RecipeSpec | null>): void {
    this.io.recipeOf = recipeOf;
    this.io.recipeOfNow = recipeOfNow ?? recipeOf;
  }

  /** How a producer's shot is told outdated, for an authored scene's linked footage. */
  outdatedWith(outdated: (producer: string, manifest: { recipe: string; commit: string }) => Promise<string | null>): void {
    this.io.outdated = outdated;
  }

  transcribeWith(transcriber: transcript.Transcriber | null, changed: (name: string, file: string, state: TranscriptState) => void, waitsForModel: CompositionFolders["waitsForModel"] = () => undefined): void {
    this.io.transcriber = transcriber;
    this.io.waitsForModel = waitsForModel;
    this.io.transcriptChanged = changed;
  }

  /** Who hears each time a sound file's beats are analysed, for the Script's music moments. */
  beatsWith(changed: (name: string, file: string) => void): void {
    this.io.beatsChanged = changed;
  }

  /** After a change to the sound, any file a voice clip plays and has no words for is transcribed. */
  private async voiced(name: string, change: Promise<CompositionDetail>): Promise<CompositionDetail> {
    const made = await change;
    return transcript.transcribeVoices(this.io, name, made.audio) ? this.read(name) : made;
  }

  /** A sound file's transcript, or a 404 when it has none yet. */
  async transcript(name: string, file: string): Promise<Transcript> {
    await this.io.record(name);
    const kept = await transcript.readTranscript(this.io, name, file);
    if (!kept) throw new CompositionError(404, `"${file}" in "${name}" has no transcript yet.`);
    return kept;
  }

  /** A sound file transcribed again, on demand. */
  async transcribe(name: string, file: string): Promise<CompositionDetail> {
    await this.io.record(name);
    transcript.transcribe(this.io, name, file, true);
    return this.read(name);
  }

  /** A stretch of a sound file heard again by the transcriber's vote of windows (comedy-pass 530); changes nothing. */
  async hearAgain(name: string, file: string, from: number, to: number): Promise<transcript.HeardAgain> {
    await this.io.record(name);
    return transcript.hearAgain(this.io, name, file, from, to);
  }

  /** A word's edges moved in its file's transcript; what holds to it follows. */
  editWord(name: string, file: string, id: string, change: WordEdit): Promise<CompositionDetail> {
    return transcript.editWord(this.io, name, file, id, change);
  }

  /** The word edits transcribing again couldn't find, let go of. */
  forgetLostWords(name: string, file: string): Promise<CompositionDetail> {
    return transcript.forgetLost(this.io, name, file);
  }


  // What is held to a voice's words, and the captions made from them (`anchors.ts`, `captions.ts`, HomeStudio#106).

  /** A scene's start, a cue's start or end, or a camera keyframe held to a word, or let go. */
  setAnchor(name: string, request: SetAnchor): Promise<CompositionDetail> {
    return anchors.setAnchor(this.io, name, request);
  }

  /** The owner's caption overrides: words hidden, a word's own text, breaks. */
  editCaptions(name: string, edit: CaptionEdit): Promise<CompositionDetail> {
    return anchors.editCaptions(this.io, name, edit);
  }

  /** The MCP tool `narration_brief`: each voice clip's words in the composition's seconds, its sentences and pauses. */
  async narration(name: string): Promise<NarrationBrief> {
    return transcript.narrationOf(this.io, name, (await this.read(name)).audio);
  }

  /** The Script (T3.1): its moments in its own seconds, what was said, done and marked, scene by scene (`script.ts`). */
  script(name: string): Promise<Script> {
    return script.readScript(this.io, name);
  }


  // A scene's cues and cue elements (`elements.ts`).

  setCue(name: string, slot: string, cue: Cue, format?: string): Promise<CompositionDetail> {
    return elements.setCue(this.io, name, slot, cue, format);
  }

  /** A caption on each action of a scene's footage, in the producer's words, as one change. */
  captionActions(name: string, slot: string): Promise<CompositionDetail> {
    return elements.captionActions(this.io, name, slot);
  }

  /** A scene's camera track applied after, set whole (HomeStudio#98). */
  setSceneJoint(name: string, slot: string, joint: SetSceneJoint): Promise<CompositionDetail> {
    return elements.setSceneJoint(this.io, name, slot, joint);
  }

  makeContinuous(name: string): Promise<CompositionDetail> {
    return makeTracksContinuous(this.io, name);
  }

  setCamera(name: string, slot: string, actions: CameraAction[]): Promise<CompositionDetail> {
    return elements.setCamera(this.io, name, slot, actions);
  }

  /** The camera follows whoever talks over a stretch of the composition, from its recordings' speakers (two-new-shows 413). */
  followSpeakers(name: string, span: { from?: number; to?: number; id?: string }, opts: FollowOptions): Promise<FollowAnswer> {
    return followSpeakers(this.io, name, span, opts);
  }

  /** A followed cut's edges moved: the follow runs again over its old and new span, inside the change that moved them (507). */
  refollow(name: string, range: CutRange, old: { from: number; to: number }): Promise<void> {
    return refollowRange(this.io, name, range, old);
  }

  /** The framing of a stretch moved left or right by a share of the picture, inside the change that says so (790). */
  shiftFraming(name: string, span: { from: number; to: number }, by: number): Promise<boolean> {
    return shiftFraming(this.io, name, span, by);
  }

  /** The camera's shot list over a stretch, planned from who stands where, who speaks and the reactions, as its recordings' `shots` track (two-new-shows 441). */
  planShots(name: string, span: { from?: number; to?: number; id?: string }, opts: PlanOptions): Promise<PlanAnswer> {
    return planShotsIn(this.io, name, span, opts);
  }

  /** Who said each word over a stretch, from the faces, the voices and the conversation, as its voices' `who-said` track (two-new-shows 443). */
  whoSaid(name: string, span: { from?: number; to?: number }, opts: WhoSaidOptions): Promise<WhoSaidAnswer> {
    if (!this.studies) throw new CompositionError(409, "The who-said step isn't set up on this engine.");
    return whoSaidIn(this.io, name, span, opts, this.studies);
  }

  /** A stretch's voice words, as transcribed or as heard (inspects-runs 460): read only. */
  voiceWords(name: string, span: { from?: number; to?: number }, heard: boolean): Promise<VoiceWordsAnswer> {
    return voiceWordsIn(this.io, name, span, heard);
  }

  private studies: Studies | null = null;

  /** What the who-said step runs with: the agent, the cache, ffmpeg. Answers the studying it does, for the engine to stop as it closes. */
  whoSaidWith(tools: WhoSaidTools): Studies {
    this.studies?.stop();
    return (this.studies = new Studies(tools));
  }

  removeCue(name: string, slot: string, id: string): Promise<CompositionDetail> {
    return elements.removeCue(this.io, name, slot, id);
  }

  editElement(name: string, edit: CueElementEdit): Promise<CompositionDetail> {
    return elements.editElement(this.io, name, edit);
  }

  copyElement(name: string, copy: CueElementCopy): Promise<CompositionDetail> {
    return elements.copyElement(this.io, name, copy);
  }

  removeElement(name: string, slot: string, id: string): Promise<CompositionDetail> {
    return scenes.removeItems(this.io, name, { texts: [{ slot, id }] });
  }

  /** An overlay taken off its scene, by its id: one change. */
  removeOverlay(name: string, id: string): Promise<CompositionDetail> {
    return this.io.one(name, async () => {
      await removeOverlay(this.io, name, id);
      return this.io.editRead(name, `Composition: ${name}, overlay ${id} removed`);
    });
  }

  refreshMarks(name: string, slot: string, spans?: NewComposition["spans"]): Promise<CompositionDetail> {
    return elements.refreshMarks(this.io, name, slot, spans);
  }


  // A scene's HyperFrames variables (`variables.ts`).

  setVariables(name: string, change: SceneVariables): Promise<CompositionDetail> {
    return variables.setVariables(this.io, name, change);
  }


  // Its formats, their roots and pictures, and their framing (`formats.ts`).

  addFormat(name: string, width: number, height: number, kind?: "stills"): Promise<CompositionDetail> {
    return formats.addFormat(this.io, name, width, height, kind);
  }

  removeFormat(name: string, id: string): Promise<CompositionDetail> {
    return formats.removeFormat(this.io, name, id);
  }

  // Its languages and its lines in each (`languages.ts`, ADR 0008).

  addLanguage(name: string, language: string): Promise<CompositionDetail> {
    return languages.addLanguage(this.io, name, language);
  }

  removeLanguage(name: string, language: string): Promise<CompositionDetail> {
    return languages.removeLanguage(this.io, name, language);
  }

  lines(name: string): Promise<CompositionLines> {
    return languages.lines(this.io, name);
  }

  setLine(name: string, edit: LineEdit): Promise<CompositionDetail> {
    return languages.setLine(this.io, name, edit);
  }

  async formatRoot(name: string, id?: string): Promise<{ format: CompositionFormat; html: string } | null> {
    await this.films(name);
    return formats.formatRoot(this.io, name, id);
  }

  async writeFormatRoot(name: string, id: string): Promise<string> {
    await this.films(name);
    await this.captions(name);
    return formats.writeFormatRoot(this.io, name, id);
  }

  async snapshot(name: string, id: string | undefined, at: number[], take: (folder: string, at: number[], out: string) => Promise<string[]>): Promise<{ format: string; files: string[] }> {
    await this.films(name);
    await this.captions(name);
    await scenes.copyThree(this.io, name);
    return formats.snapshot(this.io, name, id, at, take);
  }

  framing(name: string): Promise<FramingScene[]> {
    return formats.framing(this.io, name);
  }

  setFraming(name: string, edit: FramingEdit): Promise<FramingScene[]> {
    return formats.setFraming(this.io, name, edit);
  }


  // Its footage: the cases its shots came from, and filmed shots and passes put in (`footage.ts`).

  setCases(name: string, cases: Map<string, CaseRef>, links: SceneVariables[] = []): Promise<CompositionDetail> {
    return footage.setCases(this.io, name, cases, links);
  }

  putFootage(name: string, shot: string, producerId: string, filmed: string): Promise<CompositionDetail> {
    return footage.putFootage(this.io, name, shot, producerId, filmed);
  }

  /** An authored scene's footage that names its case (`data-case`), each with its case's recipe and values. */
  linkedFootage(name: string, slot: string): ReturnType<typeof linkedFootage.footageIn> {
    return linkedFootage.footageIn(this.io, name, slot);
  }

  /** The one footage of an authored scene naming case `ref`; a 404 when none does. */
  linkedFootageOf(name: string, slot: string, ref: string): ReturnType<typeof linkedFootage.linkOf> {
    return linkedFootage.linkOf(this.io, name, slot, ref);
  }

  /** Whether `shot` is a film of the linked footage's case. */
  isFilmOfLink(link: Awaited<ReturnType<typeof linkedFootage.linkOf>>, shot: string): Promise<boolean> {
    return linkedFootage.isFilmOf(this.io, link, shot);
  }

  /** A film of a linked case put in as the `src` of every element of the scene naming it; with `everywhere`, of every authored scene naming it. One change. */
  putLinkedFootage(name: string, slot: string, ref: string, filmed: string, everywhere = false): Promise<CompositionDetail> {
    return linkedFootage.putLinked(this.io, name, slot, ref, filmed, everywhere);
  }

  putPass(name: string, shot: string, producerId: string, filmed: string, format: string): Promise<CompositionDetail> {
    return footage.putPass(this.io, name, shot, producerId, filmed, format);
  }

  // A scene's other films and cases as choices that only build on top (`alternatives.ts`).

  sceneChoices(name: string, slot: string): Promise<SceneChoices> {
    return alternatives.sceneChoices(this.io, name, slot);
  }

  addAlternative(name: string, slot: string, add: AddAlternative): Promise<CompositionDetail> {
    return alternatives.addAlternative(this.io, name, slot, add);
  }

  chooseAlternative(name: string, slot: string, choose: ChooseAlternative): Promise<CompositionDetail> {
    return alternatives.chooseAlternative(this.io, name, slot, choose);
  }

  /** The shots one footage element of an authored scene can swap to, ranked. */
  footageCandidates(name: string, slot: string, element: string): Promise<FootageCandidates> {
    return swap.footageCandidates(this.io, name, slot, element);
  }

  swapFootage(name: string, slot: string, body: SwapFootage): Promise<SwapAnswer> {
    return swap.swapFootage(this.io, name, slot, body);
  }

  /** One linked element of an authored scene made to play another case, keeping the one it played. */
  chooseLinked(name: string, slot: string, choice: LinkedChoice): Promise<CompositionDetail> {
    return alternatives.chooseLinked(this.io, name, slot, choice);
  }

  /** The producer's shot each scene's footage is now, by slot; empty for a brought-in project. */
  playing(name: string): Promise<Map<string, string>> {
    return footage.playingOf(this.io, name);
  }


  // Projects brought in from a producer's folder (`brought-in.ts`).

  /** A brought-in project made HomeStudio's own, its scenes authored (`brought-in.ts`). One change. */
  adopt(name: string): Promise<CompositionDetail> {
    return broughtIn.adopt(this.io, name);
  }

  importFrom(producer: string, rel: string, name?: string): Promise<CompositionDetail> {
    return broughtIn.importFrom(this.io, producer, rel, name);
  }

  importProject(name: string, folder: string, source: CompositionSource): Promise<CompositionDetail> {
    return broughtIn.importProject(this.io, name, folder, source);
  }

  manifestOf(name: string, shot: string): Record<string, unknown> | null {
    return broughtIn.manifestOf(this.io, name, shot);
  }


  // What needs changing, pinned to a span of it (`comments.ts`).

  readonly comments = {
    list: (name: string, state?: "open" | "resolved" | "all") => comments.list(this.io, name, state),
    one: (name: string, id: string) => comments.one(this.io, name, id),
    add: (name: string, input: NewComment) => comments.add(this.io, name, input),
    edit: (name: string, id: string, edits: CommentEdit) => comments.edit(this.io, name, id, edits),
    answer: (name: string, id: string, words: string, who?: CommentWho) => comments.answer(this.io, name, id, words, who),
    resolve: (name: string, id: string, words?: string, who?: CommentWho) => comments.resolve(this.io, name, id, words, who),
    reopen: (name: string, id: string) => comments.reopen(this.io, name, id),
    remove: (name: string, id: string) => comments.remove(this.io, name, id),
    removeWaiting: (name: string) => comments.removeWaiting(this.io, name),
  };
}
