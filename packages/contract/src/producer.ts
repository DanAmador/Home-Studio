import type {
  CatalogResponse,
  CheckRequest,
  CheckResponse,
  DescribeResponse,
  FilmOutcome,
  FilmProgress,
  FilmRequest,
  Parameters,
  StatusResponse,
} from "./generated";
import type { ProducerStatus } from "./api";

/**
 * `record`'s request (HomeStudio#95): a person plays a performance into the producer's app, in its
 * recorder's own window, and on Done the producer keeps it and writes a recipe from it.
 */
export interface RecordRequest {
  /** The performance's and its recipe's name, lowercase with single dashes: the recipe is called this. */
  name: string;
  /** What it shows, in a sentence: the performance's `about`, and so its recipe's. */
  about?: string;
  /** A scripted performance played in place of a person's (tests, demos). What it names is the recorder's own. */
  script?: string;
  /** Without a window: only a scripted performance can be played so. */
  headless?: boolean;
  /** Where the recording starts: one of the producer's places, with its params. Without it, wherever its recorder starts. */
  start?: Start;
  /** The producer's fixture parameters (a sample, a seed), for what its recorder makes before the app opens. */
  parameters?: Parameters;
}

/** A place of a producer's app to start at (a web producer's provider declares them), with the params its route takes. */
export interface Start {
  place: string;
  params?: Record<string, unknown>;
}

/** What a recording says as it goes. Its end is `record`'s answer. */
export type RecordProgress =
  /** The app is open in the recorder's window: its Record starts a clip. */
  | { type: "recording" }
  /** A clip started (Record). */
  | { type: "clip"; clip: string }
  /** The clip ended (Stop), titled if the performer named it. */
  | { type: "stopped"; clip: string; title?: string }
  /** A moment worth a beat was marked. */
  | { type: "moment"; name: string };

/**
 * How a recording ended. `done`: the performance is kept (its file, relative to the producer's
 * folder) and a recipe written from it (its name, as `describe` lists it). `cancelled`: nothing is
 * kept. `failed`: nothing is kept, and why.
 */
export type RecordOutcome =
  | { state: "done"; performance: string; recipe: string; clips: number }
  | { state: "cancelled"; message: string }
  | { state: "failed"; message: string };

/** A producer's recorder: one recording at a time, cancelled through `signal`. */
export interface Recorder {
  record(request: RecordRequest, onProgress?: (progress: RecordProgress) => void, signal?: AbortSignal): Promise<RecordOutcome>;
}

export interface FilmHooks {
  /** Called once the producer has the film, with its own id for it: what `resume` and `cancel` take. */
  onStarted?: (handle: string) => void;
}

/**
 * The seam. HomeStudio's queue, experiment expansion and screens call only this, and name no
 * platform. An adapter makes one for each configured producer: the Unity adapter by calling
 * `homestudio_*` commands over HTTP, a browser adapter by driving Playwright. `probe`, `resume`
 * and `cancel` are optional adapter capabilities beside the contract's five operations.
 */
export interface Producer {
  /** The recipes, with typed parameters and what each needs, and the producer's value types. */
  describe(): Promise<DescribeResponse>;
  /** The entries a recipe's parameters can name, by kind. */
  catalog(): Promise<CatalogResponse>;
  /** Whether a recipe with these parameters would film, without entering Play. */
  check(request: CheckRequest): Promise<CheckResponse>;
  /**
   * Film one shot into `request.folder`. Ends in a shot or a code, never in
   * error text. `onProgress` reports frames done out of total.
   */
  film(request: FilmRequest, onProgress?: (progress: FilmProgress) => void, hooks?: FilmHooks): Promise<FilmOutcome>;
  /** Ready, or a refusal code. */
  status(): Promise<StatusResponse>;
  /**
   * A cheap readiness answer for HomeStudio's header, asked every couple of seconds while
   * someone is watching. It must not get in the way of a running film. Optional: without it the
   * header asks `status`.
   */
  probe?(): Promise<ProducerStatus>;
  /**
   * Follows a film started before HomeStudio restarted, by its handle, to the ending `film` would
   * have had. `notBefore`: a shot in the folder older than this isn't the one. Optional: without it
   * the queue looks in the folder, else films again.
   */
  resume?(handle: string, request: FilmRequest, onProgress?: (progress: FilmProgress) => void, notBefore?: string): Promise<FilmOutcome>;
  /** Asks the producer to stop a running film. Says what came of it, in words; never rejects. Optional: without it a running film can't be cancelled. */
  cancel?(handle: string): Promise<string>;
  /**
   * Its recorder, when it offers one (HomeStudio#95): a web producer's `record.ts` beside its
   * recipes. Optional, and null when this producer has none: the studio then shows no Record.
   */
  recorder?(): Recorder | null;
}
