import { randomUUID } from "node:crypto";
import type { Recorder, RecordOutcome, RecordProgress, RecordRequest } from "@homestudio/contract";
import type { RecordRun } from "@homestudio/contract/api";

/** Why a record run can't start or be cancelled: the status to answer with, and the words. */
export class RecordRunError extends Error {
  constructor(
    readonly status: 404 | 409,
    message: string,
  ) {
    super(message);
  }
}

const copy = (s: RecordRun): RecordRun => structuredClone(s);

/**
 * Record runs in producers' recorders (HomeStudio#95): one at a time per producer, each followed as
 * its recorder says how it goes, and the last one kept in memory to show. A record run isn't a film
 * job: it waits on a person, not the queue, and ends with the engine that started it.
 */
export class RecordRuns {
  private readonly sessions = new Map<string, RecordRun>();
  private readonly cancels = new Map<string, AbortController>();

  constructor(
    private readonly emit: (session: RecordRun) => void,
    /** Once a record run is done: its producer has a new recipe to describe. */
    private readonly onDone: (producer: string) => void = () => undefined,
  ) {}

  /** The producer's record run now, or its last; null when it has had none. */
  get(producer: string): RecordRun | null {
    const s = this.sessions.get(producer);
    return s ? copy(s) : null;
  }

  /** Starts a record run in `recorder`. Refused while this producer records already, or while `busy` says why it can't. */
  start(producer: string, recorder: Recorder, request: RecordRequest, busy: string | null = null): RecordRun {
    if (this.cancels.has(producer)) throw new RecordRunError(409, `${producer} is recording already: one recording at a time.`);
    if (busy) throw new RecordRunError(409, busy);
    const session: RecordRun = {
      id: randomUUID(),
      producer,
      name: request.name,
      about: request.about ?? null,
      state: "recording",
      open: false,
      clips: [],
      moments: [],
      cancelling: false,
      startedAt: new Date().toISOString(),
      endedAt: null,
      outcome: null,
    };
    const cancel = new AbortController();
    this.sessions.set(producer, session);
    this.cancels.set(producer, cancel);
    this.emit(copy(session));
    const said = (p: RecordProgress) => {
      if (session.state !== "recording") return;
      if (p.type === "recording") session.open = true;
      else if (p.type === "clip") session.clips.push({ name: p.clip, title: null, recording: true });
      else if (p.type === "stopped") {
        const clip = session.clips.findLast((c) => c.name === p.clip);
        if (clip) Object.assign(clip, { recording: false, title: p.title ?? clip.title });
      } else if (p.type === "moment") session.moments.push(p.name);
      this.emit(copy(session));
    };
    const end = (outcome: RecordOutcome) => {
      this.cancels.delete(producer);
      for (const c of session.clips) c.recording = false;
      Object.assign(session, { state: outcome.state, outcome, cancelling: false, endedAt: new Date().toISOString() });
      if (outcome.state === "done") this.onDone(producer);
      this.emit(copy(session));
    };
    void Promise.resolve()
      .then(() => recorder.record(request, said, cancel.signal))
      .then(end, (error: unknown) => end({ state: "failed", message: error instanceof Error ? error.message : String(error) }));
    return copy(session);
  }

  /** Asks the record run in progress to stop and keep nothing. */
  cancel(producer: string): RecordRun {
    const cancel = this.cancels.get(producer);
    const session = this.sessions.get(producer);
    if (!cancel || !session) throw new RecordRunError(409, `${producer} isn't recording.`);
    session.cancelling = true;
    cancel.abort();
    this.emit(copy(session));
    return copy(session);
  }

  /** Whether the producer is recording now. */
  recording(producer: string): boolean {
    return this.cancels.has(producer);
  }

  /** The engine is closing: every record run is cancelled. */
  stopAll(): void {
    for (const cancel of this.cancels.values()) cancel.abort();
  }
}
