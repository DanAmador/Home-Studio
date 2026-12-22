import { watch, type FSWatcher } from "node:fs";
import type { ServerResponse } from "node:http";
import type { Producer } from "@homestudio/contract";
import type { EngineEvent, ProducerStatus } from "@homestudio/contract/api";
import type { ResolvedProducer } from "./config";

/** Server-sent events: how the UI hears that a folder or the Editor changed, without polling. */
export class EventHub {
  private readonly clients = new Set<ServerResponse>();
  private readonly listeners = new Set<() => void>();
  private readonly hearing = new Set<(event: EngineEvent) => void>();

  get size(): number {
    return this.clients.size;
  }

  /** Called when the first client arrives or the last one leaves. */
  onPresence(listener: () => void): void {
    this.listeners.add(listener);
  }

  add(res: ServerResponse): void {
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    this.clients.add(res);
    this.send(res, { type: "hello" });
    res.on("close", () => {
      this.clients.delete(res);
      this.listeners.forEach((l) => l());
    });
    this.listeners.forEach((l) => l());
  }

  emit(event: EngineEvent): void {
    for (const res of this.clients) this.send(res, event);
    for (const fn of this.hearing) {
      try {
        fn(event);
      } catch {
        /* a listener's own fault: the clients and the other listeners still hear it */
      }
    }
  }

  /** Hears every event in process, as the clients do: the workflow conductor follows its lane jobs by it. Answers the function that stops it. */
  listen(fn: (event: EngineEvent) => void): () => void {
    this.hearing.add(fn);
    return () => void this.hearing.delete(fn);
  }

  heartbeat(): void {
    for (const res of this.clients) res.write(": keep-alive\n\n");
  }

  closeAll(): void {
    for (const res of this.clients) res.end();
    this.clients.clear();
  }

  private send(res: ServerResponse, event: EngineEvent): void {
    res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
  }
}

/** Tells the hub when anything under a producer's shots folder changes. Filming writes many files, so it waits for a pause. */
export function watchShots(producer: ResolvedProducer, hub: EventHub, quietMs = 400): () => void {
  let watcher: FSWatcher | null = null;
  let timer: NodeJS.Timeout | null = null;
  try {
    watcher = watch(producer.shotsDir, { recursive: true, persistent: false }, (_event, name) => {
      if (name && /(^|\/)\.DS_Store$/.test(name)) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => hub.emit({ type: "shots-changed", producer: producer.id }), quietMs);
    });
    watcher.on("error", () => watcher?.close());
  } catch {
    /* no shots folder yet; the UI's own refetch will find it later */
  }
  return () => {
    if (timer) clearTimeout(timer);
    watcher?.close();
  };
}

/**
 * Each producer's readiness, for the header. Status is cached for a second so the API and the
 * poller share work, and the poller runs only while someone is listening.
 *
 * It asks the producer's `probe`, else its `status`. The probe is the adapter's to keep cheap,
 * and to answer `filming` while its own film runs: the Unity adapter's would otherwise queue
 * behind the film job and read as "Editor busy".
 */
export class StatusBoard {
  private readonly cache = new Map<string, { at: number; status: ProducerStatus }>();
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly producers: ReadonlyMap<string, Producer>,
    private readonly hub: EventHub,
    private readonly pollMs = 2000,
  ) {
    hub.onPresence(() => this.sync());
  }

  async get(id: string): Promise<ProducerStatus | null> {
    const producer = this.producers.get(id);
    if (!producer) return null;
    const hit = this.cache.get(id);
    if (hit && Date.now() - hit.at < 1000) return hit.status;
    const status = await readiness(producer);
    this.cache.set(id, { at: Date.now(), status });
    return status;
  }

  /** The last status the board heard, however old, without asking the producer: the workers row reads only what is known. */
  cached(id: string): ProducerStatus | null {
    return this.cache.get(id)?.status ?? null;
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private sync(): void {
    if (this.hub.size > 0 && !this.timer) {
      this.timer = setInterval(() => void this.poll(), this.pollMs);
      this.timer.unref();
      this.hub.heartbeat();
      void this.poll();
    } else if (this.hub.size === 0) this.stop();
  }

  private async poll(): Promise<void> {
    await Promise.all(
      [...this.producers.keys()].map(async (id) => {
        const before = this.cache.get(id)?.status;
        this.cache.delete(id);
        const status = await this.get(id);
        if (status && (!before || changed(before, status))) this.hub.emit({ type: "status", producer: id, status });
      }),
    );
    this.hub.heartbeat();
  }
}

/** The producer's probe, else its status. A producer that rejects or throws is offline, with its words as the detail. */
async function readiness(producer: Producer): Promise<ProducerStatus> {
  const checkedAt = new Date().toISOString();
  try {
    if (producer.probe) return await producer.probe();
    const { ready, refusal, detail } = await producer.status();
    return { state: ready ? "ready" : "busy", ready, refusal: ready ? null : (refusal ?? "not_ready"), detail, details: {}, checkedAt };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { state: "offline", ready: false, refusal: "not_ready", detail, details: {}, checkedAt };
  }
}

const changed = (a: ProducerStatus, b: ProducerStatus) =>
  JSON.stringify({ ...a, checkedAt: "" }) !== JSON.stringify({ ...b, checkedAt: "" });
