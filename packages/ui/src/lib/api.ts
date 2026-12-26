import type { CameraAction } from "@homestudio/contract";
import type {
  StorageRowId,
  ModelsView,
  StorageView,
  ProgramsView,
  RunPreset,
  SaveRunPresetRequest,
  WorkflowForm,
  AddAlternative,
  AddRecordings,
  LinkedChoice,
  FootageCandidates,
  SwapAnswer,
  SwapFootage,
  SceneChoices,
  Within,
  AgentJob,
  CaptionEdit,
  SetAnchor,
  WordCut,
  WordEdit,
  ClipCopyEdit,
  CompositionAboutEdit, CompositionDelivery, CompositionDeliveryEdit, ErrorAnswer, SendToYouTube, SentToYouTube,
  CompositionDetail, CompositionLines, Line, LineEdit, LineKind, LinesAnswer,
  Connections,
  Disconnected,
  CompositionSummary,
  ComposeRequest,
  Cue,
  CueElementCopy,
  CueElementEdit,
  SetSceneJoint,
  ElementTimes,
  AudioClipEdit,
  PasteItems,
  LiftClips,
  LowerClips,
  MoveAbove,
  RemoveItems,
  AudioPeaks,
  Transcript,
  AudioTrackEdit,
  NewAudioClip,
  SceneVariables,
  SceneSplit, SoundSplit, SceneData,
  NewComposition,
  ExperimentAnswer,
  ExperimentCheck,
  ExperimentRequest,
  FilmJob,
  FilmJobRequest,
  FootagePass,
  ProducerStatus,
  Mark,
  ConfigurationBundle,
  ConfigurationImportAnswer,
  ConfigurationSummary,
  ProducerCheckResult,
  ProducerSummary,
  SavedExperiment,
  SavedValues,
  ShotDetail,
  ShotList,
  ShotMarks,
  AssistantsView,
  Worker,
  JobsView,
  CasesFromShots,
  FootageOutdated,
  FilesPicked,
  FootageAnswer,
  FootageParametersRequest,
  SceneFootage,
  Refilm,
  RefilmRequest,
  Conversation,
  DeterminismReport,
  FramingEdit,
  FramingScene,
  ConversationMessage,
  VariationsRequest,
  Export,
  ExportsView,
  RenderJob,
  RenderQuality,
  RenderRecord,
  RenderRequest,
  RecordRun,
  StudioPublish,
  CommentEdit,
  CommentsAnswer,
  CommentPass,
  CommentThread,
  NewComment,
  BringFolder,
  FolderBrought,
  FolderBrowse,
  PostFolderView,
  SaveToFolderResult,
  LibraryListing,
  LibraryReading,
  Recording,
  Script,
  FolderBindingAnswer,
  FolderBindingsAnswer,
  FolderPrepAnswer,
  BrandKit,
  CompositionHistory,
  PrepJob,
  SaveBrandKit,
  PrepModulesAnswer,
  PrepPresetsAnswer,
  PrepSaveAnswer,
  RecordingPrepPlan,
  ApplyLook,
  AppliedLook,
  BrandKitList,
  CutBits,
  CutBitsAnswer,
  RunCuts,
  SourceCuts,
  CutRecut,
  CutRestore,
  CutRangeAdd,
  CutRangeAnswer,
  CutRangeEdges,
  CutRangePromoted,
  CutBringBack,
  CutSplit,
  CutTakeOut,
  SourceRange,
  RangeSetState,
  NodePort,
  NodesAnswer,
  Workflow,
  WorkflowContinueRequest,
  WorkflowPlan,
  WorkflowRun,
  WorkflowRunListing,
  WorkflowRunRequest,
  FolderBinding,
  ProjectEdit,
  ProjectsAnswer,
  ProjectKind,
  ProjectPick,
  ProjectRecordings,
  ProjectSummary,
  ToolsView,
} from "@homestudio/contract/api";
import type { AgentSignIn, AgentsView } from "@homestudio/contract/api";
import type { PrepRecipe } from "@homestudio/contract/prep";
import type { CatalogResponse, CheckResponse, DataTrack, DescribeResponse, Experiment, Parameters, RecordRequest } from "@homestudio/contract";
import type { LabelView, LostEdit, NamedTrackQuery, QueryAnswer, SpanQuery, Track, TrackEdits, TrackHead } from "@homestudio/contract/tracks";
import type { CatalogKind, CatalogSearch } from "@homestudio/contract/catalog";
import type { StillState } from "./hyperframes";
import type { AppliedFormula, Formula, FormulaList } from "@homestudio/contract/formulas";
import type { RowName } from "@homestudio/contract/rows";
import type { SetRow } from "@homestudio/contract/api";

/**
 * What installing a block or a component answered (HomeStudio#120, #121, #140, #144). Exactly one of `scene`
 * and `mounted` is there when a second was given, and neither when none was: `scene` for a block put on the
 * cut as a scene of its own, `mounted` for one laid over the scene playing at that second.
 */
/** A timed line of a scene's file, placed on a composition's timeline (`GET /api/compositions/:name/script/lines`). */
export type PlacedLine = Line & { at: number; until: number; slot: string; path: string[] };

export interface InstalledItem {
  item: { name: string; type: CatalogKind };
  files: string[];
  /** A block put on the cut as a scene of its own: the second of the composition it starts at. */
  scene?: { slot: string; at: number; seconds: number };
  /**
   * A block mounted over the scene playing there: the host it went on, the scene it covers (`over`), how far
   * **into that scene** it begins (`start`, not a second of the cut) and how long it plays there — its own
   * length, or what was left of the scene.
   */
  mounted?: { slot: string; over: string; start: number; seconds: number };
  composition: CompositionDetail;
}

/** What applying a component to a scene answered, minus the composition (HomeStudio#122, #133, #139). */
export interface ComponentApplied {
  item: { name: string; type: CatalogKind };
  installed: boolean;
  files: string[];
  scene: { slot: string; how: "merged" | "mounted" };
  /** The notes the engine could not write: the timeline calls this component still needs from the one who animates it. */
  wiring: string[];
  /** How many of its notes the engine wrote into the scene as timeline calls. */
  wired: number;
  /** It brought no markup of its own: its style and script name a class the owner has to put on an element. */
  bare: boolean;
  /**
   * The selectors (`.hf-soft-blur-in`) a bare component needs on elements of the owner's own, when the engine could tell
   * with certainty (HomeStudio#142). Absent or empty for one that brought markup, and for one whose selectors it could
   * not tell, which the rail then does not name.
   */
  places?: string[];
}

/** A track as `GET …/tracks` lists it: its head with the owner's names, and how many words, events, segments or rows it has; no body. */
export type ListedTrack = TrackHead & { names: LabelView[]; lost?: LostEdit[]; count?: number };

/** `GET /api/library/recordings/:folder/:file/tracks` (prep-recipes#160): a recording's tracks, its saved queries and the owner's params for them. */
export interface TracksListing {
  recording: string;
  seconds: number;
  tracks: ListedTrack[];
  /** Every query a ref may name: the recording's own, then its recipe's. */
  queries: NamedTrackQuery[];
  /** The recording's params by query handle: a bar where the owner left it. */
  params: TrackEdits["params"];
  lost: LostEdit[];
  problems: { track: string; message: string }[];
  /** Track id to its body's hash, plus "edits" to the owner's edits' version: a body is read again only when its hash moves. */
  read: Record<string, string>;
}

/** A curve channel's bytes (`v = byte / 255`), frame i covering `[start + i·hop, start + (i+1)·hop)` seconds of the recording. */
export interface CurveBytes {
  hop: number;
  start: number;
  frames: number;
  bytes: Uint8Array;
}

/** `PATCH …/tracks/edits`: the owner's edits on a recording's tracks, kept apart from what the modules made (154). */
export interface TrackEditPatch {
  /** Track id, then segment id: its edges, title or tags; `null` gives a module's segment back as it was made. */
  segments?: Record<string, Record<string, { start?: number; end?: number; title?: string | null; tags?: string[] | null; removed?: boolean } | null>>;
  added?: Record<string, { label: string; start: number; end: number; title?: string; tags?: string[] }[]>;
  /** Track id, then label id (S2, P1): the owner's name for it (`null` takes it off) and what it is linked to. */
  labels?: Record<string, Record<string, { name?: string | null; link?: string | null } | null>>;
  /** Query handle, then param: its value on this recording (a bar); `null` goes back to the recipe's. */
  params?: Record<string, Record<string, number | null>>;
  queries?: { put?: NamedTrackQuery[]; remove?: string[] };
}

/** A recording's routes, by `<folder>/<file>`: the folder is up to the first slash, the file the rest. */
const recordingPath = (rec: string) => {
  const i = rec.indexOf("/");
  return `library/recordings/${encodeURIComponent(i < 0 ? rec : rec.slice(0, i))}/${encodeURIComponent(i < 0 ? "" : rec.slice(i + 1))}`;
};

/** A channel's bytes: the route answers them raw, with where they sit in time in its headers. */
async function curveBytes(path: string): Promise<CurveBytes> {
  const res = await fetchWithin(`/api/${path}`, READ_LIMIT_MS);
  if (!res.ok) {
    let message = `${res.status} ${res.statusText}`;
    let code: string | null = null;
    try {
      const body = (await res.json()) as Partial<ErrorAnswer>;
      message = body.message ?? message;
      code = body.error ?? null;
    } catch {
      /* not JSON */
    }
    throw new ApiError(res.status, message, code);
  }
  const bytes = new Uint8Array(await res.arrayBuffer());
  const num = (h: string, or: number) => {
    const v = Number(res.headers.get(h));
    return res.headers.get(h) !== null && Number.isFinite(v) ? v : or;
  };
  return { hop: num("x-curve-hop", 0.04), start: num("x-curve-start", 0), frames: num("x-curve-frames", bytes.length), bytes };
}

/** The UI talks to the engine's HTTP API and to nothing else. */

/** `POST /api/workflows/check`. */
export interface WorkflowCheck {
  ok: boolean;
  problems: string[];
  ports: Record<string, { takes: NodePort[]; makes: NodePort[] }>;
  /** What a step will do without a track this machine can't make (561): said before the run, not a problem. */
  notes?: string[];
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** The engine's error code: a refusal such as `filming` on a 503, `bad_request`, `not_found`, `conflict`. */
    readonly code: string | null = null,
    /** The engine's word that a failed send left nothing on the channel that its message does not name; false is "not said", not "something did". */
    readonly leftNothingUp = false,
  ) {
    super(message);
  }
}

/** How long a read waits for the engine, and a write (a send may carry a whole transcript): past it the request gives up and the page says so. */
export const READ_LIMIT_MS = 15_000;
export const WRITE_LIMIT_MS = 60_000;

/** Whether the engine's last request ran out of time; the app shows its notice while this is true and a request getting through clears it. */
let silent = false;
const listeners = new Set<() => void>();
function setSilent(next: boolean) {
  if (silent === next) return;
  silent = next;
  listeners.forEach((l) => l());
}
export const engineSilence = {
  get: () => silent,
  subscribe: (l: () => void) => {
    listeners.add(l);
    return () => void listeners.delete(l);
  },
};

/** `fetch` that gives up after `ms`, with the same error an unreachable engine gives (a 504 with no engine code), so pages retry it and say so. The caller's own signal still cancels it. */
async function fetchWithin(url: string, ms: number, init?: RequestInit): Promise<Response> {
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), ms);
  const signal = init?.signal ? AbortSignal.any([init.signal, timeout.signal]) : timeout.signal;
  try {
    const res = await fetch(url, { ...init, signal });
    setSilent(false);
    return res;
  } catch (e) {
    if (timeout.signal.aborted && !init?.signal?.aborted) {
      setSilent(true);
      throw new ApiError(504, "Engine is not answering");
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

/** Failed actions (a write the engine refused or never answered): the one default notice every screen shows, so none fails without a sign. */
export interface FailedAction {
  id: number;
  title: string;
  detail: string;
  raw?: string;
}
const failedListeners = new Set<(f: FailedAction) => void>();
let failedCount = 0;
export const failedActions = {
  subscribe: (l: (f: FailedAction) => void) => {
    failedListeners.add(l);
    return () => void failedListeners.delete(l);
  },
  /** Whoever says this failure in its own place, as the timeline does: told as it catches it, the notice leaves it out. */
  saidHere: (error: unknown) => {
    if (error instanceof Error) saidElsewhere.add(error);
  },
};
const saidElsewhere = new WeakSet<Error>();
function reportFailed(error: unknown) {
  // A request the page itself cancelled is not a failure; a silent engine already has its own notice.
  if (error instanceof DOMException && error.name === "AbortError") return;
  if (engineSilence.get()) return;
  // After whoever asked has caught it, and may say it itself.
  setTimeout(() => {
    if (error instanceof Error && saidElsewhere.has(error)) return;
    const { title, detail, raw } = explain(error);
    failedListeners.forEach((l) => l({ id: ++failedCount, title, detail, raw }));
  });
}

/** For a request that waits on the owner (a file window): no time limit, as far as a timer goes. */
const NO_LIMIT_MS = 2 ** 31 - 1;

async function request<T>(path: string, init?: RequestInit, ms?: number): Promise<T> {
  const write = !!init?.method && init.method !== "GET";
  try {
    return await requestOnce<T>(path, init, ms);
  } catch (e) {
    if (write) reportFailed(e);
    throw e;
  }
}

async function requestOnce<T>(path: string, init?: RequestInit, ms = init?.method && init.method !== "GET" ? WRITE_LIMIT_MS : READ_LIMIT_MS): Promise<T> {
  const res = await fetchWithin(`/api/${path}`, ms, init);
  if (!res.ok) {
    let message = `${res.status} ${res.statusText}`;
    let code: string | null = null;
    let leftNothingUp = false;
    try {
      const body = (await res.json()) as Partial<ErrorAnswer>;
      message = body.message ?? message;
      code = body.error ?? null;
      leftNothingUp = body.leftNothingUp === true;
    } catch {
      /* not JSON */
    }
    throw new ApiError(res.status, message, code, leftNothingUp);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

function get<T>(path: string, params: Record<string, string> = {}): Promise<T> {
  const qs = new URLSearchParams(params).toString();
  return request<T>(`${path}${qs ? `?${qs}` : ""}`);
}

const send = <T>(method: "POST" | "PUT" | "PATCH", path: string, body: unknown, signal?: AbortSignal) =>
  request<T>(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal });
const post = <T>(path: string, body: unknown, signal?: AbortSignal) => send<T>("POST", path, body, signal);
/** A file sent as the body, saying how much of it has gone (0 to 1): `fetch` can't say. No time limit, since a long show takes as long as it takes. */
const upload = <T>(path: string, file: File, onProgress: (sent: number) => void) =>
  new Promise<T>((resolve, reject) => {
    const sending = new XMLHttpRequest();
    sending.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    sending.onerror = () => reject(new TypeError("Failed to fetch"));
    sending.onload = () => {
      let body: unknown;
      try {
        body = JSON.parse(sending.responseText);
      } catch {
        /* not JSON */
      }
      if (sending.status >= 200 && sending.status < 300 && body) return resolve(body as T);
      const said = body as Partial<ErrorAnswer> | undefined;
      reject(new ApiError(sending.status, said?.message ?? `${sending.status} ${sending.statusText}`, said?.error ?? null));
    };
    sending.open("POST", `/api/${path}`);
    sending.setRequestHeader("content-type", file.type || "application/octet-stream");
    sending.send(file);
  });
/** The holding scene an add or a reorder acts in (`Within`): sent only when there is one, the top level otherwise. */
const inside = (within: string | undefined): Within => (within === undefined ? {} : { in: within });

export const api = {
  version: () => get<{ version: string; storeVersion: number; updateNotice?: boolean }>("version"),
  /** Settings' Storage panel (696): what takes room, by kind, and the disk's free space. */
  storage: () => get<StorageView>("storage"),
  /** The models the steps run on, and their downloads. */
  models: () => get<ModelsView>("models"),
  downloadModel: (id: string) => post<ModelsView>(`models/${encodeURIComponent(id)}/download`, {}),
  /** Not now, on the line that offers one: it goes until another model is needed, or this one is asked for again. */
  modelsNotNow: () => post<ModelsView>("models/not-now", {}),
  /** Clears one Storage row; answers the bytes freed. */
  clearStorage: (id: StorageRowId) => post<{ freed: number }>(`storage/${id}/clear`, {}),
  producers: () => get<ProducerSummary[]>("producers"),
  status: (producer: string) => get<ProducerStatus>("status", { producer }),
  shots: (producer: string) => get<ShotList>("shots", { producer }),
  shot: (producer: string, id: string) => get<ShotDetail>("shot", { producer, id }),
  data: async (producer: string, id: string) => (await get<DataTrack>("shot/data", { producer, id })),
  recipes: (producer: string) => get<DescribeResponse>("recipes", { producer }),
  catalog: (producer: string) => get<CatalogResponse>("catalog", { producer }),
  /** `signal` drops a check whose values have since changed. */
  check: (producer: string, recipe: string, parameters: Parameters, signal?: AbortSignal) => post<CheckResponse>("check", { producer, recipe, parameters }, signal),
  film: (request: FilmJobRequest) => post<FilmJob>("films", { ...request, requestedBy: "ui" }),
  films: () => get<FilmJob[]>("films"),
  /** A producer's recording now, or its last (HomeStudio#95); null when it has had none. */
  recordRun: (producer: string) => get<RecordRun | null>(`producers/${encodeURIComponent(producer)}/record`),
  record: (producer: string, request: RecordRequest) => post<RecordRun>(`producers/${encodeURIComponent(producer)}/record`, request),
  cancelRecord: (producer: string) => post<RecordRun>(`producers/${encodeURIComponent(producer)}/record/cancel`, {}),
  workers: () => get<Worker[]>("workers"),
  assistants: () => get<AssistantsView>("assistants"),
  jobs: () => get<JobsView>("jobs"),
  /** Stops a recording's prep (352: `cancel_prep` had no button): a waiting one is taken off, a running one's module stopped. */
  cancelPrep: (id: string) => post<PrepJob>(`prep-jobs/${encodeURIComponent(id)}/cancel`, {}),
  /** Every render of every composition, and the jobs with no render yet. */
  exports: (query: Record<string, string> = {}) => get<ExportsView>("exports", query),
  /** One export with each scene's lineage: a render by its path (`<composition>/<format>/<render>`), a job by its id. */
  exportOf: (id: string) => get<Export>(`exports/${id.split("/").map(encodeURIComponent).join("/")}`),
  /** One job per format asked for (every format when unsaid). */
  render: (request: RenderRequest) => post<RenderJob[]>("renders", { ...request, requestedBy: "ui" }),
  framing: (name: string) => get<FramingScene[]>(`compositions/${encodeURIComponent(name)}/framing`),
  setFraming: (name: string, edit: FramingEdit) => send<FramingScene[]>("PUT", `compositions/${encodeURIComponent(name)}/framing`, edit),
  filmFootagePass: (name: string, slot: string, body: FootagePass) => post<{ job: FilmJob }>(`compositions/${encodeURIComponent(name)}/scenes/${encodeURIComponent(slot)}/footage/pass`, body),
  addFormat: (name: string, width: number, height: number) => post<CompositionDetail>(`compositions/${encodeURIComponent(name)}/formats`, { width, height }),
  /** The composition's languages and every line with its words in each (ADR 0008). */
  lines: (name: string) => get<CompositionLines>(`compositions/${encodeURIComponent(name)}/lines`),
  setLine: (name: string, edit: LineEdit) => send<CompositionDetail>("PUT", `compositions/${encodeURIComponent(name)}/lines`, edit),
  addLanguage: (name: string, language: string) => post<CompositionDetail>(`compositions/${encodeURIComponent(name)}/languages`, { language }),
  removeLanguage: (name: string, language: string) => request<CompositionDetail>(`compositions/${encodeURIComponent(name)}/languages/${encodeURIComponent(language)}`, { method: "DELETE" }),
  removeFormat: (name: string, id: string) => request<CompositionDetail>(`compositions/${encodeURIComponent(name)}/formats/${encodeURIComponent(id)}`, { method: "DELETE" }),
  renders: (composition: string) => get<RenderRecord[]>("renders", { composition }),
  /** Deletes a finished render (`format` null: one made before formats). */
  deleteRender: (composition: string, format: string | null, id: string) =>
    request<void>(`renders/${[composition, format, id].filter(Boolean).map((x) => encodeURIComponent(x!)).join("/")}`, { method: "DELETE" }),
  /** Opens a finished export's folder in the system's file manager; `opened` false when the engine has no display (a server): the path is for the owner to copy. */
  showExportInFolder: (id: string) => post<{ path: string; opened: boolean }>(`exports/${id.split("/").map(encodeURIComponent).join("/")}/show-in-folder`, {}),
  /** The chosen post folder for saving approved clips and their captions (posting-queue 816). */
  postFolder: () => get<PostFolderView>("post-folder"),
  setPostFolder: (folder: string | null) => send<PostFolderView>("PUT", "post-folder", { folder }),
  /** Copies one or several finished exports and their captions into the chosen post folder, numbered in order (posting-queue 816). */
  saveExportsToFolder: (ids: string[]) => post<SaveToFolderResult>("exports/save-to-folder", { ids }),
  cancelRender: (id: string) => post<RenderJob>(`render-jobs/${encodeURIComponent(id)}/cancel`, {}),
  /** A waiting render made the next to run, behind the one running. */
  runRenderNext: (id: string) => post<RenderJob>(`render-jobs/${encodeURIComponent(id)}/run-next`, {}),
  /** A failed or cancelled render queued again, as a new job of the same request. */
  retryRender: (id: string) => post<RenderJob>(`render-jobs/${encodeURIComponent(id)}/retry`, { requestedBy: "ui" }),
  /** A finished render (an export's id) rendered again as a request of its own, at `quality` or its own. */
  renderAgain: (exportId: string, quality?: RenderQuality) =>
    post<RenderJob>(`exports/${exportId.split("/").map(encodeURIComponent).join("/")}/render-again`, { requestedBy: "ui", ...(quality ? { quality } : {}) }),
  setHold: (producer: string, on: boolean) => send<Worker>("PUT", `producers/${encodeURIComponent(producer)}/hold`, { on }),
  checkProducer: (producer: string) => post<ProducerCheckResult>(`producers/${encodeURIComponent(producer)}/check`, {}),
  /** The AI agents installed on the engine's machine, and the one to use, taken up at once (777, 788). */
  agents: () => get<AgentsView>("agents"),
  chooseAgent: (id: string) => post<AgentsView>("agents", { id }),
  /** Opens an installed agent's own sign-in in the browser (755). */
  signInAgent: (id: string) => post<AgentSignIn>("agents/signin", { id }),
  /** External programs checked by the engine (ffmpeg); AI agents are listed by `agents()`. */
  programs: () => get<ProgramsView>("programs"),
  configuration: () => get<ConfigurationSummary>("configuration"),
  /** What Claude can do, and what only a person can. */
  tools: () => get<ToolsView>("tools"),
  reloadConfiguration: () => post<ConfigurationSummary>("configuration/reload", {}),
  switchConfiguration: (configuration: string) => post<ConfigurationSummary>("configuration/switch", { configuration }),
  exportConfiguration: () => get<ConfigurationBundle>("configuration/export"),
  importConfiguration: (bundle: unknown, confirm?: boolean) => post<ConfigurationImportAnswer>("configuration/import", { bundle, ...(confirm ? { confirm: true } : {}) }),
  cancelFilm: (id: string) => post<FilmJob>(`films/${encodeURIComponent(id)}/cancel`, {}),
  runFilmNext: (id: string) => post<FilmJob>(`films/${encodeURIComponent(id)}/run-next`, {}),
  marks: (producer: string, shot: string) => get<ShotMarks>("marks", { producer, shot }),
  saveMarks: (producer: string, shot: string, marks: Mark[]) => send<ShotMarks>("PUT", "marks", { producer, shot, marks }),
  /** Values of the producer's value types saved by name, for any recipe that takes the type. */
  values: (producer: string) => get<SavedValues>("values", { producer }),
  saveValue: (producer: string, type: string, name: string, value: unknown) => send<SavedValues>("PUT", "values", { producer, type, name, value }),
  removeValue: (producer: string, type: string, name: string) =>
    request<SavedValues>(`values?${new URLSearchParams({ producer, type, name }).toString()}`, { method: "DELETE" }),
  experiments: (producer: string, recipe: string) => get<SavedExperiment[]>("experiments", { producer, recipe }),
  /** A saved experiment's cases in order, as its films would send them, with nothing asked of the producer (each `check` null): what a grid of cases is drawn from. */
  experimentCases: (producer: string, name: string) => get<ExperimentCheck>("experiments/cases", { producer, name }),
  /** Every case of an experiment and what check says about it; nothing is saved. `signal` drops a check whose experiment has since changed. */
  checkExperiment: (producer: string, experiment: Experiment, signal?: AbortSignal) => post<ExperimentCheck>("experiments/check", { producer, experiment }, signal),
  /** Saves it, and with `queue` films every case once none fails its check. */
  saveExperiment: (request: ExperimentRequest) => post<ExperimentAnswer>("experiments", { ...request, requestedBy: "ui" }),
  compositions: () => get<CompositionSummary[]>("compositions"),
  composition: (name: string) => get<CompositionDetail>(`compositions/${encodeURIComponent(name)}`),
  newComposition: (request: NewComposition) => post<CompositionDetail>("compositions", request),
  /** Every project (gig-stress-test 347), the latest work first, Loose (name null) last. */
  projects: () => get<ProjectsAnswer>("projects-list"),
  /** The recordings a project holds, by path and kind: answered also while the library is still being read for the first time. */
  projectRecordings: (name: string) => get<ProjectRecordings>(`projects/${encodeURIComponent(name)}/recordings`),
  /** One recording, read by itself: it doesn't wait for the rest of the library. */
  recording: (rec: string) => get<Recording>(recordingPath(rec)),
  /** A project made with nothing in it (409 when the name is taken). */
  newProject: (name: string, kind?: ProjectKind) => send<unknown>("POST", "projects", { name, ...(kind ? { kind } : {}) }),
  /** Edits a project's stored fields (`title`, `brand`, `preset`, `workflow`); answers the updated project summary. */
  editProject: (name: string, edit: ProjectEdit) => send<ProjectSummary>("PATCH", `projects/${encodeURIComponent(name)}`, edit),
  /** Recordings and shots put into a project, or taken out (ADR 0010); answers the project. */
  projectPicks: (name: string, change: { add?: ProjectPick[]; remove?: ProjectPick[] }) => send<ProjectSummary>("PUT", `projects/${encodeURIComponent(name)}/picks`, change),
  /** Moves a composition into a project (its `meta:project`; null takes it off): one change Undo takes back. Answers its summary, with what put it where it is. */
  moveToProject: (name: string, project: string | null) => send<CompositionSummary>("PUT", `compositions/${encodeURIComponent(name)}/project`, { project }),
  /** Puts a library folder in a project; null takes it off, and its name is its project again. */
  setFolderProject: (folder: string, project: string | null) => send<FolderBinding>("PUT", `library/folders/${encodeURIComponent(folder)}/project`, { project }),
  /** A composition off the list, its folder moved into the store’s .trash (204). */
  deleteComposition: (name: string) => request<void>(`compositions/${encodeURIComponent(name)}`, { method: "DELETE" }),
  /** The library of recordings (HomeStudio#112): its folders, a file dropped in (streamed as the body), one taken out, and one put on a composition by reference. */
  /** No time limit: the first after a start waits until every recording is read, and `libraryReading` says how far that is. */
  library: (q?: string) => request<LibraryListing>(`library${q ? `?${new URLSearchParams({ q })}` : ""}`, undefined, NO_LIMIT_MS),
  libraryReading: () => get<LibraryReading>("library-reading"),
  uploadRecording: (folder: string, file: File, onProgress?: (sent: number) => void) => {
    const to = `library/recordings?${new URLSearchParams({ folder, name: file.name }).toString()}`;
    return onProgress ? upload<Recording>(to, file, onProgress) : request<Recording>(to, { method: "POST", headers: { "content-type": file.type || "application/octet-stream" }, body: file });
  },
  /** The computer's own file window, opened by the engine: what is picked is linked where it is. Answers once the owner has closed it. */
  pickFiles: (folder: string, project: string) => request<FilesPicked>("library/pick-files", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ folder, project }) }, NO_LIMIT_MS),
  /** The sub-folders of a folder on the engine's machine, or with no path where footage usually is (the Add a folder picker). */
  browseFolders: (path?: string) => get<FolderBrowse>("library/browse", path ? { path } : {}),
  /** A directory on the engine's machine linked, where it is, into one library folder: nothing crosses the browser. */
  bringFolder: (request: BringFolder) => post<FolderBrought>("library/folders/from-path", { ...request, requestedBy: "ui" }),
  /** A library recording's words, once it has been heard. */
  recordingTranscript: (rec: string) => get<Transcript>(`${recordingPath(rec)}/transcript`),
  removeRecording: (path: string) => request<void>(`library/recordings/${path.split("/").map(encodeURIComponent).join("/")}`, { method: "DELETE" }),
  addRecording: (name: string, recording: string, within?: string) => post<CompositionDetail>(`compositions/${encodeURIComponent(name)}/recordings`, { recording, ...inside(within) }),
  /** Library recordings put in at a place, or at the end, as one change; answers the composition. */
  addRecordings: (name: string, add: AddRecordings) => post<CompositionDetail>(`compositions/${encodeURIComponent(name)}/recordings`, add),
  /**
   * A recording's tracks (prep-recipes#160, #161): the listing, one track as read (its body with the owner's edits laid over),
   * a curve channel's bytes (or its max per bin, for a sketch), a saved or ad-hoc query read now, the owner's edits, letting
   * lost edits go, and what Claude is told of them (#164). Nothing here starts a job.
   */
  recordingTracks: (rec: string) => get<TracksListing>(`${recordingPath(rec)}/tracks`),
  recordingTrack: (rec: string, id: string) => get<Track>(`${recordingPath(rec)}/tracks/${encodeURIComponent(id)}`),
  trackCurve: (rec: string, id: string, label: string) => curveBytes(`${recordingPath(rec)}/tracks/${encodeURIComponent(id)}/curve/${encodeURIComponent(label)}`),
  trackCurveBins: (rec: string, id: string, label: string, bins: number, from?: number, to?: number) =>
    get<{ track: string; label: string; hop: number; start: number; frames: number; from: number; to: number; bins: number; min: number[]; max: number[] }>(
      `${recordingPath(rec)}/tracks/${encodeURIComponent(id)}/curve/${encodeURIComponent(label)}`,
      { bins: String(bins), ...(from !== undefined ? { from: String(from) } : {}), ...(to !== undefined ? { to: String(to) } : {}) },
    ),
  queryTracks: (rec: string, body: { handle?: string; query?: SpanQuery; params?: Record<string, number>; cap?: number; withWords?: boolean }) => post<QueryAnswer>(`${recordingPath(rec)}/tracks/query`, body),
  editTracks: (rec: string, patch: TrackEditPatch) => send<TrackEdits>("PATCH", `${recordingPath(rec)}/tracks/edits`, patch),
  /** Undo and Redo of the owner's track edits (the engine keeps the stacks until it restarts): taking the newest back, bringing it again. */
  undoTrackEdit: (rec: string) => post<{ edits: TrackEdits; undid: string }>(`${recordingPath(rec)}/tracks/edits/undo`, {}),
  redoTrackEdit: (rec: string) => post<{ edits: TrackEdits; redid: string }>(`${recordingPath(rec)}/tracks/edits/redo`, {}),
  forgetLostTrackEdits: (rec: string) => request<TrackEdits>(`${recordingPath(rec)}/tracks/edits/lost`, { method: "DELETE" }),
  trackBrief: (rec: string) => get<unknown>(`${recordingPath(rec)}/track-brief`),
  /**
   * Prep (prep-recipes#163): the modules and which one each capability runs here, the presets modules ship, the preps in
   * the store, a folder's binding, and asking for a prep of a folder or of a recording's steps. A save and a binding run
   * nothing: they answer what a prep would run, for the page to offer.
   */
  prepModules: (rescan = false) => get<PrepModulesAnswer>("prep/modules", rescan ? { rescan: "true" } : {}),
  prepPresets: () => get<PrepPresetsAnswer>("prep/presets"),
  preps: () => get<{ preps: PrepRecipe[] }>("preps"),
  /** `preset` (`<module>/<id>`) records which shipped preset a new copy came from. */
  savePrep: (recipe: PrepRecipe, preset?: string, where?: "store" | "configuration") => {
    const q = new URLSearchParams();
    if (preset) q.set("preset", preset);
    if (where) q.set("where", where);
    const qs = q.toString();
    return send<PrepSaveAnswer>("PUT", `preps/${encodeURIComponent(recipe.id)}${qs ? `?${qs}` : ""}`, recipe);
  },
  removePrep: (id: string) => request<void>(`preps/${encodeURIComponent(id)}`, { method: "DELETE" }),
  prepBindings: () => get<FolderBindingsAnswer>("prep/bindings"),
  folderBinding: (folder: string) => get<FolderBindingAnswer>(`library/folders/${encodeURIComponent(folder)}/prep-binding`),
  bindFolder: (folder: string, prep: string | null) => send<FolderBindingAnswer>("PUT", `library/folders/${encodeURIComponent(folder)}/prep-binding`, { prep }),
  prepFolder: (folder: string) => post<FolderPrepAnswer>(`library/folders/${encodeURIComponent(folder)}/prep`, { requestedBy: "ui" }),
  /** One recording's prep: `steps` with `force` re-runs those steps; the answer is the job, or `queued: false` when nothing would run. */
  prepRecording: (rec: string, steps?: string[], force?: boolean) =>
    post<PrepJob | { queued: false; recording: Recording }>(`${recordingPath(rec)}/prep`, { ...(steps ? { steps } : {}), ...(force ? { force } : {}), requestedBy: "ui" }),
  recordingPrepPlan: (rec: string) => get<RecordingPrepPlan>(`${recordingPath(rec)}/prep`),
  /** A recording's bits cut into a new composition, one scene each, in one change (prep-recipes#165); with `look`, dressed in a brand kit's look too. */
  cutBits: (rec: string, request: CutBits) => post<CutBitsAnswer>(`${recordingPath(rec)}/bits`, request),
  /** The brand kits in the store (prep-recipes#178), and one's picture. */
  brands: () => get<BrandKitList>("brands"),
  brandPicture: (id: string) => `/api/brands/${encodeURIComponent(id)}/picture`,
  /** A brand kit made or written over whole (352: `save_brand` had no page). */
  saveBrand: (id: string, kit: SaveBrandKit) => send<BrandKit>("PUT", `brands/${encodeURIComponent(id)}`, kit),
  /** A brand kit's look put on a composition: its title card, captions, tag and end card, as one change. */
  applyLook: (name: string, look: ApplyLook) => post<AppliedLook>(`compositions/${encodeURIComponent(name)}/look`, look),
  /** What a composition is for: its title, about, language and meta (meta replaced whole). */
  /** A composition's edit log, newest last, each line with what made it (352). */
  history: (name: string, limit = 50) => get<CompositionHistory>(`compositions/${encodeURIComponent(name)}/history?limit=${limit}`),
  setAbout: (name: string, edit: CompositionAboutEdit) => send<CompositionDetail>("PATCH", `compositions/${encodeURIComponent(name)}`, edit),
  /** Which destinations the engine holds an account for. An unreadable token file is an error answer here, never "disconnected". */
  connections: () => get<Connections>("connections"),
  /** The engine forgets the account either way; `revoked` says whether Google was told to withdraw the grant too. */
  disconnectYouTube: () => request<Disconnected>("connections/youtube", { method: "DELETE" }),
  /** The owner's word that Google has audited the project: nothing can ask Google, so the engine takes it from them. */
  setYouTubeAudited: (audited: boolean) => send<Connections>("PATCH", "connections/youtube", { audited }),
  /** What a composition goes out as, and which of its renders goes: one record for the video, not one per take. */
  delivery: (name: string) => get<CompositionDelivery>(`compositions/${encodeURIComponent(name)}/delivery`),
  setDelivery: (name: string, edit: CompositionDeliveryEdit) => send<CompositionDelivery>("PUT", `compositions/${encodeURIComponent(name)}/delivery`, edit),
  /** One Claude turn writes the title, description and tags, shared and per format, over what is there; it answers the delivery as written. */
  writeDelivery: (name: string) => post<CompositionDelivery>(`compositions/${encodeURIComponent(name)}/delivery/write`, {}),
  /** One request that answers when every upload is done, which can be minutes: there is no progress to read meanwhile. */
  sendToYouTube: (name: string, body: SendToYouTube) => post<SentToYouTube>(`compositions/${encodeURIComponent(name)}/send/youtube`, body),
  /** A scene's own clip title and what it shows, over its shot's; null goes back to the shot's. */
  /** A scene's camera track applied after, whole (HomeStudio#98). */
  setCamera: (name: string, slot: string, actions: CameraAction[]) => send<CompositionDetail>("PUT", `compositions/${encodeURIComponent(name)}/scenes/${encodeURIComponent(slot)}/camera`, { actions }),
  setClipCopy: (name: string, slot: string, edit: ClipCopyEdit) => send<CompositionDetail>("PUT", `compositions/${encodeURIComponent(name)}/scenes/${encodeURIComponent(slot)}/copy`, edit),
  /** Another composition put inside this one as a scene, by reference (HomeStudio#115). */
  addComposition: (name: string, composition: string, within?: string) => post<CompositionDetail>(`compositions/${encodeURIComponent(name)}/compositions`, { composition, ...inside(within) }),
  /**
   * HyperFrames' own registry of blocks and components (HomeStudio#119), what the Media rail shows: not
   * `catalog` above, which is a producer's catalog, so it is read under `/api/hyperframes/`.
   */
  hyperframesCatalog: (query: { q?: string; tag?: string; type?: CatalogKind } = {}) =>
    get<CatalogSearch>("hyperframes/catalog", Object.fromEntries(Object.entries(query).filter(([, v]) => v))),
  /**
   * Asks for the picture of a block the registry has none of (HomeStudio#135): the engine takes it one at a time, in
   * a folder of its own, and answers whether it is there, being made or could not be. Asked again while the tile is on
   * screen, which is what keeps it in the queue; a component is a 404.
   */
  hyperframesStill: (name: string) => post<{ state: StillState }>(`hyperframes/stills/${encodeURIComponent(name)}`, {}),
  /**
   * A block or a component of the registry installed into the composition (HomeStudio#120), as one change
   * Undo takes back; with `at`, seconds of the composition, a block is also put on the cut there as a scene
   * in the same change (HomeStudio#121). A component given an `at` is refused.
   *
   * A block the registry tags an overlay is instead **mounted over** the scene playing at that second
   * (HomeStudio#140, #144) and answers `mounted` in place of `scene`: the host it went on, the scene it is
   * over, how far into that scene it begins and how long it plays there. `alone: true` is "put it on its
   * own", the scene of #121 unchanged, and is offered on the same drop rather than asked first (#136).
   */
  installHyperframesItem: (name: string, item: string, at?: number, alone?: boolean) =>
    post<InstalledItem>(`compositions/${encodeURIComponent(name)}/hyperframes/items`, { name: item, ...(at === undefined ? {} : { at }), ...(alone ? { alone } : {}) }),
  /**
   * A component of the registry applied to one scene (HomeStudio#122), installed first when the composition
   * hasn't got it, both as one change; `wiring` is what the component's own comments leave for whoever animates it,
   * `wired` how many of its notes the engine wrote into the scene, `bare` that it brought no markup (HomeStudio#139) and
   * `places` the selectors it then needs on elements of the owner's own (HomeStudio#142).
   */
  applyHyperframesItem: (name: string, slot: string, item: string) =>
    post<ComponentApplied & { composition: CompositionDetail }>(
      `compositions/${encodeURIComponent(name)}/scenes/${encodeURIComponent(slot)}/hyperframes/items`,
      { name: item },
    ),
  /** The formulas in the store, by name (HomeStudio#125). */
  formulas: () => get<FormulaList>("formulas"),
  /** What a composition is made of, saved under a name; a name already taken is a 409 unless `replace` (HomeStudio#125). */
  saveFormula: (composition: string, name: string, replace?: boolean) => post<Formula>("formulas", { composition, name, ...(replace ? { replace } : {}) }),
  /** A formula taken out of the store; what it was applied to keeps what it put there. */
  removeFormula: (id: string) => request<void>(`formulas/${encodeURIComponent(id)}`, { method: "DELETE" }),
  /** A formula applied to a composition (HomeStudio#126): the per-step account, `changed` false when the composition already says it. */
  applyFormula: (name: string, id: string) => post<AppliedFormula>(`compositions/${encodeURIComponent(name)}/formulas/${encodeURIComponent(id)}`, {}),
  addShots: (name: string, shots: NewComposition["shots"], spans?: NewComposition["spans"], within?: string) => post<CompositionDetail>(`compositions/${encodeURIComponent(name)}/shots`, { shots, spans, ...inside(within) }),
  removeShot: (name: string, slot: string) => request<CompositionDetail>(`compositions/${encodeURIComponent(name)}/shots/${encodeURIComponent(slot)}`, { method: "DELETE" }),
  /** Scenes, sounds and cue elements deleted together: one Undo. */
  removeItems: (name: string, items: RemoveItems) => post<CompositionDetail>(`compositions/${encodeURIComponent(name)}/delete`, items),
  /** Clips of the main row put in a row above, clips above moved there, and brought down again: one Undo each. */
  liftClips: (name: string, clips: LiftClips) => post<CompositionDetail>(`compositions/${encodeURIComponent(name)}/lift`, clips),
  lowerClips: (name: string, clips: LowerClips) => post<CompositionDetail>(`compositions/${encodeURIComponent(name)}/lower`, clips),
  moveAbove: (name: string, clips: MoveAbove) => post<CompositionDetail>(`compositions/${encodeURIComponent(name)}/above/move`, clips),
  /** Copies of clips, sounds and cue elements put in together: one Undo. */
  pasteItems: (name: string, items: PasteItems) => post<CompositionDetail>(`compositions/${encodeURIComponent(name)}/paste`, items),
  moveShot: (name: string, slot: string, to: number) => post<CompositionDetail>(`compositions/${encodeURIComponent(name)}/shots/${encodeURIComponent(slot)}/move`, { to }),
  refreshMarks: (name: string, slot: string, spans?: NewComposition["spans"]) => post<CompositionDetail>(`compositions/${encodeURIComponent(name)}/shots/${encodeURIComponent(slot)}/marks`, { spans }),
  /** A cue; with `format`, only that format's own box and words of it, `cue.formats[format]` (none: it plays the shared ones). */
  setCue: (name: string, slot: string, cue: Cue, format?: string) => send<CompositionDetail>("PUT", `compositions/${encodeURIComponent(name)}/cues`, format ? { slot, cue, format } : { slot, cue }),
  /** Any cue element, property by property, on any composition (a brought-in one's store copy too). */
  editElement: (name: string, edit: CueElementEdit) => send<CompositionDetail>("PATCH", `compositions/${encodeURIComponent(name)}/elements`, edit),
  /** A scene's joint with the one before it: transition, blend, ease, carry (scenes-blend 393). */
  setSceneJoint: (name: string, slot: string, joint: SetSceneJoint) => send<CompositionDetail>("PUT", `compositions/${encodeURIComponent(name)}/scenes/${encodeURIComponent(slot)}/joint`, joint),
  /** Old zooms and camera moves turned into keys that blend; one Undo. */
  makeContinuous: (name: string) => post<CompositionDetail>(`compositions/${encodeURIComponent(name)}/continuous`, {}),
  /** The camera follows whoever talks, from its recordings' speakers (413); one Undo. */
  followSpeakers: (name: string) => post<{ composition: CompositionDetail }>(`compositions/${encodeURIComponent(name)}/follow-speakers`, {}).then((a) => a.composition),
  copyElement: (name: string, copy: CueElementCopy) => post<CompositionDetail>(`compositions/${encodeURIComponent(name)}/elements/copy`, copy),
  /** A scene's HTML as its file holds it: what an edit of part of it is worked out against. */
  sceneHtml: (name: string, slot: string) =>
    get<{ slot: string; authored: boolean; file: string; html: string }>(`compositions/${encodeURIComponent(name)}/scenes/${encodeURIComponent(slot)}/html`),
  /** Find-and-replaces in a scene's HTML, each exactly once, as one change Undo takes back. */
  editSceneHtml: (name: string, slot: string, edits: { find: string; replace: string }[]) =>
    send<CompositionDetail>("PUT", `compositions/${encodeURIComponent(name)}/scenes/${encodeURIComponent(slot)}/html`, { edits }),
  removeElement: (name: string, slot: string, id: string) =>
    request<CompositionDetail>(`compositions/${encodeURIComponent(name)}/elements?${new URLSearchParams({ slot, id }).toString()}`, { method: "DELETE" }),
  /** A scene's HyperFrames variables: its declarations replaced whole, its values merged (null takes one away). */
  setVariables: (name: string, change: SceneVariables) => send<CompositionDetail>("PUT", `compositions/${encodeURIComponent(name)}/variables`, change),
  /** A recipe put in as a new scene: its values (defaults where left out) saved as a new case, filmed at once, played once it lands. */
  addScene: (name: string, scene: { producer: string; recipe: string; set?: Record<string, unknown> }) =>
    post<{ composition: CompositionDetail; slot: string; job: FilmJob }>(`compositions/${encodeURIComponent(name)}/scenes`, { ...scene, requestedBy: "ui" }),
  /** An authored scene made a recipe of the store's scenes producer, filmed at once and played by reference once it lands. */
  makeSceneRecipe: (name: string, slot: string, recipe: string) =>
    post<{ composition: CompositionDetail; slot: string; recipe: string; job: FilmJob }>(`compositions/${encodeURIComponent(name)}/scenes/${encodeURIComponent(slot)}/recipe`, { recipe, requestedBy: "ui" }),
  /** What a scene's footage recorded, from the composition's own copy, and where in its clip the scene starts. */
  sceneData: (name: string, slot: string) => get<SceneData>(`compositions/${encodeURIComponent(name)}/scenes/${encodeURIComponent(slot)}/data`),
  /** How long a scene plays: its end trimmed, or let out up to its footage's end; the scenes after it follow. */
  setSceneLength: (name: string, slot: string, seconds: number) => send<CompositionDetail>("PUT", `compositions/${encodeURIComponent(name)}/scenes/${encodeURIComponent(slot)}/length`, { seconds }),
  /** Retiming on the timeline (HomeStudio#102): where a scene starts in its footage, its speed, a split, the scenes' order, cues moved together. */
  setHead: (name: string, slot: string, head: number) => send<CompositionDetail>("PUT", `compositions/${encodeURIComponent(name)}/scenes/${encodeURIComponent(slot)}/head`, { head }),
  setSpeed: (name: string, slot: string, rate: number) => send<CompositionDetail>("PUT", `compositions/${encodeURIComponent(name)}/scenes/${encodeURIComponent(slot)}/speed`, { rate }),
  splitScene: (name: string, slot: string, split: SceneSplit) => post<CompositionDetail>(`compositions/${encodeURIComponent(name)}/scenes/${encodeURIComponent(slot)}/split`, split),
  setOrder: (name: string, slots: string[], within?: string) => send<CompositionDetail>("PUT", `compositions/${encodeURIComponent(name)}/order`, { slots, ...inside(within) }),
  /** Scenes made of scenes: neighbouring scenes of one level made one scene that holds them, and a holding scene's scenes lifted back into its place. */
  groupScenes: (name: string, slots: string[], title?: string) => post<CompositionDetail>(`compositions/${encodeURIComponent(name)}/scenes/group`, title ? { slots, title } : { slots }),
  ungroupScene: (name: string, slot: string) => post<CompositionDetail>(`compositions/${encodeURIComponent(name)}/scenes/${encodeURIComponent(slot)}/ungroup`, {}),
  /** A scene's other films and cases as choices: what it holds and what's on offer, one added beside them (and played, with `play`), which plays. Nothing is overwritten. */
  sceneAlternatives: (name: string, slot: string) => get<SceneChoices>(`compositions/${encodeURIComponent(name)}/scenes/${encodeURIComponent(slot)}/alternatives`),
  addAlternative: (name: string, slot: string, add: AddAlternative) => post<CompositionDetail>(`compositions/${encodeURIComponent(name)}/scenes/${encodeURIComponent(slot)}/alternatives`, add),
  chooseAlternative: (name: string, slot: string, playing: number) => send<CompositionDetail>("PUT", `compositions/${encodeURIComponent(name)}/scenes/${encodeURIComponent(slot)}/alternatives/playing`, { playing }),
  /** One linked element of an authored scene made to play another case, keeping the one it played among its choices. */
  chooseLinked: (name: string, slot: string, choice: LinkedChoice) => send<CompositionDetail>("PUT", `compositions/${encodeURIComponent(name)}/scenes/${encodeURIComponent(slot)}/footage/choice`, choice),
  /** The shots one footage element can swap to, ranked, with the moment a swap keeps on its second. */
  footageCandidates: (name: string, slot: string, element: string) => get<FootageCandidates>(`compositions/${encodeURIComponent(name)}/scenes/${encodeURIComponent(slot)}/footage/candidates?element=${encodeURIComponent(element)}`),
  /** One footage element made to play another shot, its in-point moved to keep its sync moment on its second; the answer says when it couldn't. */
  swapFootage: (name: string, slot: string, body: SwapFootage) => send<SwapAnswer>("PUT", `compositions/${encodeURIComponent(name)}/scenes/${encodeURIComponent(slot)}/footage/swap`, body),
  /** A range of the timeline taken out, picture and sound, everything after it closing up: one change. */
  cutRange: (name: string, range: { start: number; end: number }) => post<CompositionDetail>(`compositions/${encodeURIComponent(name)}/range/cut`, range),
  /** Its sound (HomeStudio#103): a file dropped in (placed on a track at a moment, when said), a file's peaks, clips and tracks. */
  uploadAudio: (name: string, file: File, place?: { track: number; start: number }) =>
    request<CompositionDetail>(`compositions/${encodeURIComponent(name)}/audio/files?${new URLSearchParams({ name: file.name, ...(place ? { track: String(place.track), start: String(Math.round(place.start * 1000) / 1000) } : {}) }).toString()}`, {
      method: "POST",
      headers: { "content-type": file.type || "application/octet-stream" },
      body: file,
    }),
  audioPeaks: (name: string, file: string) => get<AudioPeaks>(`compositions/${encodeURIComponent(name)}/audio/files/${encodeURIComponent(file)}/peaks`),
  /** A voice's words (HomeStudio#105), and transcribing it again. */
  transcript: (name: string, file: string) => get<Transcript>(`compositions/${encodeURIComponent(name)}/audio/files/${encodeURIComponent(file)}/transcript`),
  transcribe: (name: string, file: string) => post<CompositionDetail>(`compositions/${encodeURIComponent(name)}/audio/files/${encodeURIComponent(file)}/transcript`, {}),
  addAudioClip: (name: string, clip: NewAudioClip) => post<CompositionDetail>(`compositions/${encodeURIComponent(name)}/audio/clips`, clip),
  editAudioClip: (name: string, id: string, edit: AudioClipEdit) => send<CompositionDetail>("PATCH", `compositions/${encodeURIComponent(name)}/audio/clips/${encodeURIComponent(id)}`, edit),
  removeAudioClip: (name: string, id: string) => request<CompositionDetail>(`compositions/${encodeURIComponent(name)}/audio/clips/${encodeURIComponent(id)}`, { method: "DELETE" }),
  /** A sound linked to a scene, so it moves and goes with it; and let go again, staying where it is. */
  linkAudioClip: (name: string, id: string, clip: string) => send<CompositionDetail>("PUT", `compositions/${encodeURIComponent(name)}/audio/clips/${encodeURIComponent(id)}/link`, { clip }),
  unlinkAudioClip: (name: string, id: string) => request<CompositionDetail>(`compositions/${encodeURIComponent(name)}/audio/clips/${encodeURIComponent(id)}/link`, { method: "DELETE" }),
  /** A sound cut in two by itself, at a moment of the composition. */
  splitAudioClip: (name: string, id: string, split: SoundSplit) => post<CompositionDetail>(`compositions/${encodeURIComponent(name)}/audio/clips/${encodeURIComponent(id)}/split`, split),
  editAudioTrack: (name: string, n: number, edit: AudioTrackEdit) => send<CompositionDetail>("PATCH", `compositions/${encodeURIComponent(name)}/audio/tracks/${n}`, edit),
  /** A row's lock and eye. */
  setRow: (name: string, row: RowName, change: SetRow) => send<CompositionDetail>("PATCH", `compositions/${encodeURIComponent(name)}/rows/${row}`, change),
  /** What is held to a voice's words (HomeStudio#106): a scene's start, a cue's start or end, a camera keyframe; a null word lets go. */
  setAnchor: (name: string, anchor: SetAnchor) => send<CompositionDetail>("PUT", `compositions/${encodeURIComponent(name)}/anchors`, anchor),
  /** The captions' overrides: words hidden, a word's own text, breaks. */
  editCaptions: (name: string, edit: CaptionEdit) => send<CompositionDetail>("PATCH", `compositions/${encodeURIComponent(name)}/captions`, edit),
  /** Words cut out of a voice clip, `from` to `to`; and a word's edges moved in its file. */
  cutWords: (name: string, clip: string, cut: WordCut) => post<CompositionDetail>(`compositions/${encodeURIComponent(name)}/audio/clips/${encodeURIComponent(clip)}/cut`, cut),
  /** A word corrected or retimed (HomeStudio#73), kept in the composition's history. */
  editWord: (name: string, file: string, id: string, edit: WordEdit) => send<CompositionDetail>("PATCH", `compositions/${encodeURIComponent(name)}/audio/files/${encodeURIComponent(file)}/transcript/words/${encodeURIComponent(id)}`, edit),
  /** Lets go of the word edits transcribing again couldn't find. */
  forgetLostWords: (name: string, file: string) => request<CompositionDetail>(`compositions/${encodeURIComponent(name)}/audio/files/${encodeURIComponent(file)}/transcript/lost`, { method: "DELETE" }),
  setTimes: (name: string, edits: ElementTimes["edits"]) => send<CompositionDetail>("PATCH", `compositions/${encodeURIComponent(name)}/elements/times`, { edits }),
  /** What Undo would take back in a composition (null: nothing), and taking it back. */
  /** What needs changing, pinned to the cut (HomeStudio#113). */
  comments: (name: string) => get<CommentsAnswer>(`compositions/${encodeURIComponent(name)}/comments`),
  /** The open comments that still need work (the owner spoke last), of one composition or all. */
  threads: (composition?: string) => get<{ threads: CommentThread[] }>("threads", composition ? { composition } : {}),
  /** A pass over the open comments by the Claude Code CLI ("Work comments"), and what it did as it goes. */
  commentPasses: () => get<{ passes: Omit<CommentPass, "entries">[] }>("comment-passes"),
  commentPass: (id: string) => get<CommentPass>(`comment-passes/${encodeURIComponent(id)}`),
  startCommentPass: (composition: string | null) => post<CommentPass>("comment-passes", { composition }),
  stopCommentPass: (id: string) => post<{ stopped: boolean }>(`comment-passes/${encodeURIComponent(id)}/stop`, {}),
  addComment: (name: string, comment: NewComment) => post<CommentsAnswer>(`compositions/${encodeURIComponent(name)}/comments`, comment),
  editComment: (name: string, id: string, edit: CommentEdit) => send<CommentsAnswer>("PATCH", `compositions/${encodeURIComponent(name)}/comments/${encodeURIComponent(id)}`, edit),
  answerComment: (name: string, id: string, words: string) => post<CommentsAnswer>(`compositions/${encodeURIComponent(name)}/comments/${encodeURIComponent(id)}/answers`, { words }),
  resolveComment: (name: string, id: string) => post<CommentsAnswer>(`compositions/${encodeURIComponent(name)}/comments/${encodeURIComponent(id)}/resolve`, {}),
  reopenComment: (name: string, id: string) => post<CommentsAnswer>(`compositions/${encodeURIComponent(name)}/comments/${encodeURIComponent(id)}/reopen`, {}),
  removeComment: (name: string, id: string) => request<CommentsAnswer>(`compositions/${encodeURIComponent(name)}/comments/${encodeURIComponent(id)}`, { method: "DELETE" }),
  /** Takes away every open comment Claude answered last (the red ones) as one change: one Undo brings them all back. */
  removeAnsweredComments: (name: string) => request<CommentsAnswer>(`compositions/${encodeURIComponent(name)}/comments?waiting=owner`, { method: "DELETE" }),
  undoable: (name: string) => get<{ next: string | null }>(`compositions/${encodeURIComponent(name)}/undo`),
  /** An imported project made HomeStudio's own, where it is: Undo takes that back. */
  adopt: (name: string) => post<CompositionDetail>(`compositions/${encodeURIComponent(name)}/adopt`, {}),
  undo: (name: string) => post<{ composition: CompositionDetail; undid: string }>(`compositions/${encodeURIComponent(name)}/undo`, {}),
  redoable: (name: string) => get<{ next: string | null }>(`compositions/${encodeURIComponent(name)}/redo`),
  redo: (name: string) => post<{ composition: CompositionDetail; redid: string }>(`compositions/${encodeURIComponent(name)}/redo`, {}),
  /** The Script (T3.1): the composition's moments in its own seconds, sorted by when they happen. Comments are in it; the page shows them in Comment mode only. */
  script: (name: string) => get<Script>(`compositions/${encodeURIComponent(name)}/script`),
  /** Timed lines of a composition's scenes, placed in the composition's seconds (`GET …/script/lines`). */
  compositionLines: (name: string, kinds: readonly (LineKind | string)[] = []) =>
    get<LinesAnswer>(`compositions/${encodeURIComponent(name)}/script/lines`, kinds.length ? { kinds: kinds.join(",") } : {}).then(
      (a) => a.lines as PlacedLine[],
    ),
  /** What the studio shows now, for an agent's `studio_state` (HomeStudio#107). */
  publishStudio: (state: StudioPublish) => send<void>("PUT", "studio", state),
  compositionCases: (name: string) => post<CasesFromShots>(`compositions/${encodeURIComponent(name)}/cases`, {}),
  /** A composition's conversation with Claude; its turns run in the engine, in the background. */
  conversation: (name: string) => get<Conversation>(`compositions/${encodeURIComponent(name)}/conversation`),
  tellClaude: (name: string, message: ConversationMessage) => post<Conversation>(`compositions/${encodeURIComponent(name)}/conversation`, message),
  stopClaude: (name: string) => post<Conversation>(`compositions/${encodeURIComponent(name)}/conversation/stop`, {}),
  /** Forgets the conversation: the next message starts a new session, told the timeline afresh. */
  newConversation: (name: string) => request<Conversation>(`compositions/${encodeURIComponent(name)}/conversation`, { method: "DELETE" }),
  /** Undo this turn: the composition as it was before the `n`th message's turn (1 first), as one change; 409 once it changed since. */
  undoClaudeTurn: (name: string, n: number) => post<Conversation>(`compositions/${encodeURIComponent(name)}/conversation/turns/${n}/undo`, {}),
  /** Films each of a composition's clips once more from its case, beside the first take, for the determinism report. */
  secondFilms: (name: string) => post<{ queued: { shot: string; job: string }[]; uncased: string[] }>(`compositions/${encodeURIComponent(name)}/second-films`, { requestedBy: "ui" }),
  determinism: (producer: string, experiments: string[]) => post<DeterminismReport>("determinism", { producer, experiments }),
  refilm: (name: string, request?: RefilmRequest) => post<Refilm>(`compositions/${encodeURIComponent(name)}/refilm`, { requestedBy: "ui", ...request }),
  /** An authored scene's footage that names its case, with its recipe's parameters. */
  sceneFootage: (name: string, slot: string) => get<SceneFootage>(`compositions/${encodeURIComponent(name)}/scenes/${encodeURIComponent(slot)}/footage`),
  /** A linked footage's case's parameters changed (and filmed again when `refilm`): the case is the producer's. */
  setFootageParameters: (name: string, slot: string, request: FootageParametersRequest) => send<FootageAnswer>("PUT", `compositions/${encodeURIComponent(name)}/scenes/${encodeURIComponent(slot)}/footage`, { requestedBy: "ui", ...request }),
  /** Puts a film of a linked footage's case in its elements' place: `shot`, else the case's newest. */
  useFootageFilm: (name: string, slot: string, ref: string, shot?: string) => post<CompositionDetail>(`compositions/${encodeURIComponent(name)}/scenes/${encodeURIComponent(slot)}/footage/use`, { case: ref, ...(shot ? { shot } : {}) }),
  /** Films a linked footage's case again; its elements play the new film once it lands. */
  refilmFootage: (name: string, slot: string, ref: string) => post<FootageAnswer>(`compositions/${encodeURIComponent(name)}/scenes/${encodeURIComponent(slot)}/footage/refilm`, { case: ref, requestedBy: "ui" }),
  /** Each shot it plays: whether its film is outdated, and a newer film of its case on offer. */
  outdated: (name: string) => get<FootageOutdated[]>(`compositions/${encodeURIComponent(name)}/outdated`),
  /** Puts a film of the shot's case in, in place of the one it plays: an offered newer film, taken. */
  useFootage: (name: string, shot: string, film: string) => send<CompositionDetail>("PUT", `compositions/${encodeURIComponent(name)}/footage/${encodeURIComponent(shot)}`, { shot: film }),
  copyComposition: (name: string, to: string, width: number, height: number) => post<CompositionDetail>(`compositions/${encodeURIComponent(name)}/copy`, { to, width, height }),
  /** A session that edits a composition from a brief: Sonnet as its main driver. */
  compose: (request: ComposeRequest) => post<AgentJob>("agent/compose", request),
  askVariations: (request: VariationsRequest) => post<AgentJob>("agent/variations", request),
  agentJob: (id: string) => get<AgentJob>(`agent/jobs/${encodeURIComponent(id)}`),
  agentJobs: () => get<AgentJob[]>("agent/jobs"),
  cancelAgentJob: (id: string) => post<AgentJob>(`agent/jobs/${encodeURIComponent(id)}/cancel`, {}),
  /** Workflows (workflows map, #255): the nodes a step can be, the workflow files, a dry plan, a run, and a run's Continue and Cancel. The run's changes arrive as `workflow` events. */
  workflowNodes: () => get<NodesAnswer>("nodes"),
  workflows: () => get<Workflow[]>("workflows"),
  /** Asks whether a workflow would run (saves nothing): the problems with their paths, and each step's ports as its node, recipe or held workflow gives them. */
  checkWorkflow: (workflow: Workflow) => post<WorkflowCheck>("workflows/check", workflow),
  /** Saves it once the check finds nothing wrong; a refusal says the check's problems. A built-in saved under its id becomes the owner's own copy. */
  saveWorkflow: (workflow: Workflow, where?: "store" | "configuration") => send<Workflow>("PUT", `workflows/${encodeURIComponent(workflow.id)}${where ? `?where=${where}` : ""}`, workflow),
  /** The run form worked out from the workflow (579): its questions, its presets (yours first) and the preset picked (`preset`, else the default). */
  workflowForm: (id: string, preset?: string) => get<WorkflowForm>(`workflows/${encodeURIComponent(id)}/form`, preset ? { preset } : {}),
  /** Saves answers to a workflow's run form as a preset of yours. */
  saveRunPreset: (id: string, body: SaveRunPresetRequest) => post<RunPreset>(`workflows/${encodeURIComponent(id)}/presets`, body),
  planWorkflow: (id: string, body: WorkflowRunRequest) => post<WorkflowPlan>(`workflows/${encodeURIComponent(id)}/plan`, body),
  runWorkflow: (id: string, body: WorkflowRunRequest) => post<WorkflowRun>(`workflows/${encodeURIComponent(id)}/run`, body),
  /** `GET /api/workflow-runs`: the runs listed, waiting on the owner first; `workflow` and `state` keep some, `composition` those with a Review waiting on it. */
  workflowRuns: (params: { workflow?: string; state?: string; composition?: string; project?: string } = {}) => get<WorkflowRunListing[]>("workflow-runs", params),
  workflowRun: (run: string) => get<WorkflowRun>(`workflow-runs/${encodeURIComponent(run)}`),
  /** `GET /api/library/recordings/:folder/:file/peaks`: a recording's peaks, kept beside it. */
  recordingPeaks: (rec: string) => get<AudioPeaks>(`${recordingPath(rec)}/peaks`),
  /** A stretch's voice words, as transcribed and, `heard`, with each line's first word where its voice starts (`was` the transcriber's times; inspects-runs 460). Read only. */
  voiceWords: (name: string, body: { from?: number; to?: number; heard?: boolean }) =>
    post<{ heard: boolean; scenes: { slot: string; recording: string; from: number; to: number; shift: number; rate?: number; words: { id: string; text: string; start: number; end: number; was?: [number, number] }[] }[] }>(`compositions/${encodeURIComponent(name)}/voice-words`, body),
  /** `GET /api/compositions/:source/cuts` (330 R2): a source's cuts with their spans, units, states and renders, and the units its runs dropped; a recording's `<folder>/<file>` is sent with its slash as %2F. */
  cuts: (source: string) => get<SourceCuts>(`compositions/${encodeURIComponent(source)}/cuts`),
  /** `POST /api/compositions/:cut/recut` (330 R5): the cut cut again from its source, to a span in the source's seconds or an edge moved by a word, a sentence or a unit; the answer is the cut as it now is. */
  recut: (cut: string, body: CutRecut) => post<CompositionDetail>(`compositions/${encodeURIComponent(cut)}/recut`, body),
  /** `POST /api/compositions/:source/cuts/restore` (337): a unit a run dropped, cut into a new proposed cut no run holds; the answer is that cut. */
  restoreCut: (source: string, body: CutRestore) => post<CompositionDetail>(`compositions/${encodeURIComponent(source)}/cuts/restore`, body),
  /** A source's cuts as ranges of it (348), each change one edit of the source that Undo takes back; each answers the range and every range of the source. */
  addCutRange: (source: string, body: CutRangeAdd) => post<CutRangeAnswer>(`compositions/${encodeURIComponent(source)}/cuts/ranges`, body),
  moveCutRange: (source: string, id: string, body: CutRangeEdges) => post<CutRangeAnswer>(`compositions/${encodeURIComponent(source)}/cuts/ranges/${encodeURIComponent(id)}/edges`, body),
  /** A clip's title and its framing (a share of the picture's width, over 0 to the right), changed by hand (790). */
  renameCutRange: (source: string, id: string, name: string) => send<CutRangeAnswer>("PUT", `compositions/${encodeURIComponent(source)}/cuts/ranges/${encodeURIComponent(id)}/name`, { name }),
  frameCutRange: (source: string, id: string, by: number) => post<CutRangeAnswer>(`compositions/${encodeURIComponent(source)}/cuts/ranges/${encodeURIComponent(id)}/frame`, { by }),
  setCutRangeState: (source: string, id: string, state: RangeSetState) => send<CutRangeAnswer>("PUT", `compositions/${encodeURIComponent(source)}/cuts/ranges/${encodeURIComponent(id)}/state`, { state }),
  /** Take words out inside one cut alone (549), without touching the show. */
  takeOutWords: (source: string, id: string, body: CutTakeOut) => post<CutRangeAnswer>(`compositions/${encodeURIComponent(source)}/cuts/ranges/${encodeURIComponent(id)}/out`, body),
  /** Bring back one taken-out stretch (`at`) or all of them (549). */
  bringBackWords: (source: string, id: string, body: CutBringBack = {}) => post<CutRangeAnswer>(`compositions/${encodeURIComponent(source)}/cuts/ranges/${encodeURIComponent(id)}/back`, body),
  /** Split one cut into two at a word or show second (549). */
  splitCut: (source: string, id: string, body: CutSplit) => post<CutRangeAnswer>(`compositions/${encodeURIComponent(source)}/cuts/ranges/${encodeURIComponent(id)}/split`, body),
  /** Join a cut with the next cut in time, putting any gap into `out` (549). */
  joinCuts: (source: string, id: string, body: { run?: string; item?: string; node?: string } = {}) => post<CutRangeAnswer>(`compositions/${encodeURIComponent(source)}/cuts/ranges/${encodeURIComponent(id)}/join`, body),
  /** A range's state, or (349) the Review of its run parked on it answered: Continue approves it, a drop rejects it, so the run goes on as the owner said. */
  decideCutRange: (source: string, range: Pick<SourceRange, "id" | "review">, state: RangeSetState) =>
    range.review && state !== "proposed" ? api.continueWorkflowRun(range.review.run, { item: range.review.item, ...(state === "rejected" ? { drop: true } : {}) }) : api.setCutRangeState(source, range.id, state),
  /** Make it a composition (349): the range's span of the source as a composition of its own, linked both ways; one change of the source. */
  promoteCutRange: (source: string, id: string) => post<CutRangePromoted>(`compositions/${encodeURIComponent(source)}/cuts/ranges/${encodeURIComponent(id)}/promote`, {}),
  removeCutRange: (source: string, id: string) => request<CutRangeAnswer>(`compositions/${encodeURIComponent(source)}/cuts/ranges/${encodeURIComponent(id)}`, { method: "DELETE" }),
  /** Renders a range from its source, in the source's shape (9:16 when it has it) or the formats asked, labelled with its name. */
  renderCutRange: (source: string, id: string, body: Pick<RenderRequest, "quality" | "formats" | "languages"> = {}) => post<CutRangeAnswer & { jobs: RenderJob[] }>(`compositions/${encodeURIComponent(source)}/cuts/ranges/${encodeURIComponent(id)}/render`, body),
  /** `GET /api/workflow-runs/:run/cuts` (340): every source a run cut, each kept to the run's cuts, those restored from its dropped units, and its dropped units. */
  runCuts: (run: string) => get<RunCuts>(`workflow-runs/${encodeURIComponent(run)}/cuts`),
  continueWorkflowRun: (run: string, body: WorkflowContinueRequest) => post<WorkflowRun>(`workflow-runs/${encodeURIComponent(run)}/continue`, body),
  cancelWorkflowRun: (run: string) => post<WorkflowRun>(`workflow-runs/${encodeURIComponent(run)}/cancel`, {}),
  /** Run again (inspects-runs 450): one failed item, or every failed item of a step, in the same run; the steps above it aren't run again. */
  retryWorkflowRun: (run: string, body: { item: string } | { step: string }) => post<WorkflowRun>(`workflow-runs/${encodeURIComponent(run)}/retry`, body),
};

/** Where HomeStudio's engine really answers: the page's own address, since the engine serves the page; under the dev server, the engine behind its proxy. */
export const engineAddress = (behindProxy: string = import.meta.env.HOMESTUDIO_ENGINE): string => behindProxy || window.location.host;

/**
 * An error from the engine in words for the page. A 503 is the Editor refusing: nothing happened,
 * and a `filming` one is expected while a film runs, so it reads as a wait, not a crash.
 */
export function explain(error: unknown): { title: string; detail: string; raw?: string } {
  if (error instanceof ApiError && unreachable(error)) {
    return { title: "The engine isn't answering", detail: "It may be restarting; the page tries again by itself. If it stays like this, close HomeStudio and open it again." };
  }
  if (error instanceof ApiError) {
    if (error.status === 503 && error.code === "filming") {
      return { title: "The Editor is filming", detail: "It can't answer until the film ends. Try again then." };
    }
    if (error.status === 503) return { title: "The Editor can't take this right now", ...withAdvice(plainly(error.message, "Nothing happened; try again in a moment."), "Nothing happened; try again in a moment.") };
    if (error.status === 502) return { title: "The producer's answer didn't match the contract", ...plainly(error.message, "Nothing was changed.") };
    return { title: "The engine refused it", ...plainly(error.message, "Nothing was changed.") };
  }
  if (error instanceof TypeError) return { title: "The engine isn't answering", detail: `Is HomeStudio still running? The page looks for it at ${engineAddress()}. Close HomeStudio and open it again if it isn't.` };
  return { title: "Something went wrong", ...plainly(error instanceof Error ? error.message : String(error), "Try again; if it keeps happening, open Details.") };
}

const withAdvice = (p: { detail: string; raw?: string }, advice: string) => (p.raw ? p : { detail: `${p.detail} ${advice}` });

/** Whether a message is the machine's: a stack trace, an exit code, a developer command or a system error code. */
const TECHNICAL = /\n\s+at\s|\bexit(?:ed)?(?: with)?(?: code| status)?\s*[:=]?\s*-?\d+|\bsignal\s+SIG|\bpnpm\b|\bnpm\b|\bE[A-Z]{3,}\b|\b(?:Type|Reference|Syntax|Range)Error\b|Command failed|\[object /;

/**
 * The one wording helper for an error message from the engine, a step of a run included: a plain
 * message is shown as it is; a technical one gets `fallback` alone and itself as
 * `raw`, for a Details fold.
 */
export function plainly(message: string, fallback = "Something went wrong."): { detail: string; raw?: string } {
  const text = message.trim();
  if (!text) return { detail: fallback };
  return TECHNICAL.test(text) ? { detail: fallback, raw: text } : { detail: text };
}

/**
 * The engine wasn't there to answer: the request never got through, or the dev proxy answered a 5xx
 * for it with no body of the engine's (every answer of the engine's own says its error code).
 */
export function unreachable(error: unknown): boolean {
  if (error instanceof TypeError) return true;
  return error instanceof ApiError && error.code === null && error.status >= 500;
}

/** How many times a page asks again for an engine it can't reach: 1 + 2 + 4 + 8 s, about as long as a restart takes. */
const REACH_TRIES = 4;

/** An engine answer is final, so only a failure to reach it is worth another try. */
export const retryReach = (count: number, error: unknown): boolean => unreachable(error) && count < REACH_TRIES;

/** Where Connect goes: a redirect to Google, so it is a page to open and not an answer to read. */
export const YOUTUBE_CONNECT_URL = "/api/connections/youtube/connect";

export type MediaFile = "clip" | "still" | "thumb";

/** A URL the browser can load directly: `<video src>`, `<img src>`. Clips are served with Range. */
/** A failed verify's picture of the page where it stopped. */
export const failurePictureUrl = (job: string) => `/api/films/${encodeURIComponent(job)}/failure.png`;

export function mediaUrl(file: MediaFile, producer: string, id: string, version?: string | null): string {
  const qs = new URLSearchParams({ producer, id, ...(version ? { v: version } : {}) });
  return `/api/shot/${file}?${qs}`;
}
