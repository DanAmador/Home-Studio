import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { ModelsView } from "@homestudio/contract/api";
import { ModelNeeded } from "./compositions/record";
import { downloadModel, type ModelDownload, modelIsThere } from "./compositions/transcript";
import type { PrepEnqueue } from "./prep/lane";
import type { MadeInline } from "./prep/runner";

/** What stopped for want of a model and goes on when it is here: a recording's prep, one file of it asked for by hand (its cleaned sound), or a composition's sound file. */
export type Waiting = ({ kind: "prep" } & Pick<PrepEnqueue, "recording" | "recipe" | "only" | "params">) | ({ kind: "made"; recording: string } & MadeInline) | { kind: "voice"; name: string; file: string };

/** What is remembered over a restart: the models something needed, those put off with Not now, and what waits for them. */
interface Kept {
  wanted: string[];
  later: string[];
  waiting: { models: string[]; what: Waiting }[];
}

export interface ModelShelfOptions {
  /** Models outside the configuration's list, shown only once something needs one. */
  others?: ModelDownload[];
  /** Where `Kept` is written; unsaid, it lasts as long as the engine. */
  file?: string;
  /** Told when what the page shows of the models moved on, downloads' progress left out. */
  changed?: () => void;
  /** Handed what waited, once every model it needs is here. */
  resume?: (waiting: Waiting[]) => void;
}

const listed = (words: string[]): string => (words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`);

/**
 * The models a configuration's steps run on: which are here, which something needs, and the downloads under way. Nothing is
 * fetched unless `download` is called, which only a person's press does (857): a step that needs a missing model says so here
 * (`need`), the page's one line offers it, and the step runs again when it arrived.
 */
export class ModelShelf {
  private readonly state = new Map<string, { running: boolean; done: number; error: string | null }>();
  private kept: Kept = { wanted: [], later: [], waiting: [] };

  constructor(
    private readonly models: ModelDownload[],
    private readonly fetchFn: typeof fetch = fetch,
    private readonly o: ModelShelfOptions = {},
  ) {
    try {
      if (o.file) this.kept = { ...this.kept, ...(JSON.parse(readFileSync(o.file, "utf8")) as Partial<Kept>) };
    } catch {
      // None yet, or a damaged one: what needs a model asks again.
    }
  }

  async view(): Promise<ModelsView> {
    await this.settle();
    const shown = [...this.models, ...(this.o.others ?? []).filter((m) => this.kept.wanted.includes(m.id))];
    const models = await Promise.all(
      shown.map(async (m) => {
        const s = this.state.get(m.id);
        return { id: m.id, name: m.name, why: m.why, optional: Boolean(m.optional), bytes: m.bytes, here: !s?.running && (await modelIsThere(m)), running: s?.running ?? false, done: s?.done ?? 0, error: s?.error ?? null };
      }),
    );
    const open = models.filter((m) => !m.here && this.kept.wanted.includes(m.id) && !this.kept.later.includes(m.id));
    const loading = open.filter((m) => m.running);
    const line = loading.length > 0 ? loading : open;
    return {
      models,
      line:
        line.length === 0
          ? null
          : {
              state: loading.length > 0 ? "loading" : "offered",
              models: line.map((m) => m.id),
              to: this.to(line.map((m) => m.id)),
              bytes: line.reduce((sum, m) => sum + m.bytes, 0),
              done: line.reduce((sum, m) => sum + m.done, 0),
              error: line.find((m) => m.error)?.error ?? null,
            },
    };
  }

  /**
   * Something needs these models. Null when they are all here; else they are offered on the page's line, `what` goes on when they
   * arrived, and the answer says so in words. `asked`: a person asked for it just now, so a model put off is offered again.
   */
  async need(ids: string[], what?: Waiting, asked = false): Promise<string | null> {
    const missing = await this.missing(ids);
    if (missing.length === 0) return null;
    const { wanted, later, waiting } = this.kept;
    const same = JSON.stringify(what);
    this.keep({
      wanted: [...new Set([...wanted, ...missing])],
      later: asked ? later.filter((id) => !missing.includes(id)) : later,
      waiting: what ? [...waiting.filter((w) => JSON.stringify(w.what) !== same), { models: missing, what }] : waiting,
    });
    return `HomeStudio needs a one-time download to ${this.to(missing)}. Press Download at the top of the page, or in Settings under Models.`;
  }

  /** `need`, for what can't go on without: throws `ModelNeeded` when one isn't here. */
  async require(ids: string[]): Promise<void> {
    const why = await this.need(ids);
    if (why) throw new ModelNeeded(ids, why);
  }

  /** Not now: the line goes, until another model is needed or a person asks for what needs these. */
  notNow(): void {
    this.keep({ ...this.kept, later: [...new Set([...this.kept.later, ...this.kept.wanted])] });
  }

  /** A person asked for work that may need a model they had put off, so it is offered again. */
  askAgain(): void {
    if (this.kept.later.length > 0) this.keep({ ...this.kept, later: [] });
  }

  /** What is here by now is no longer wanted, however it came, and what waited for it alone goes on. */
  async settle(): Promise<void> {
    if (this.kept.wanted.length === 0) return;
    const missing = new Set(await this.missing(this.kept.wanted));
    const { wanted, later, waiting } = this.kept;
    if (wanted.every((id) => missing.has(id))) return;
    const ready = waiting.filter((w) => !w.models.some((id) => missing.has(id)));
    this.keep({ wanted: wanted.filter((id) => missing.has(id)), later: later.filter((id) => missing.has(id)), waiting: waiting.filter((w) => !ready.includes(w)) });
    if (ready.length > 0) this.o.resume?.(ready.map((w) => w.what));
  }

  /** Starts a model's download, or lets the one under way go on. False for a model that isn't on the list. */
  download(id: string): boolean {
    const m = this.find(id);
    if (!m) return false;
    if (this.state.get(id)?.running) return true;
    const s = { running: true, done: 0, error: null as string | null };
    this.state.set(id, s);
    this.keep({ ...this.kept, later: this.kept.later.filter((one) => one !== id) });
    void downloadModel(m, (done) => (s.done = done), undefined, this.fetchFn)
      .catch((e: Error) => {
        const said = `${e.message}${String(e.cause ?? "")}`;
        s.error = /fetch failed|terminated|ENOTFOUND|ECONN|network/i.test(said) ? "The network dropped. What arrived is kept; Retry carries on." : e.message;
      })
      .finally(() => {
        s.running = false;
        this.o.changed?.();
        void this.settle();
      });
    return true;
  }

  private find(id: string): ModelDownload | undefined {
    return [...this.models, ...(this.o.others ?? [])].find((one) => one.id === id);
  }

  private async missing(ids: string[]): Promise<string[]> {
    // A module of the owner's may name a model this engine doesn't have: nothing to offer, so nothing to wait for.
    const here = await Promise.all(ids.map(async (id) => !this.find(id) || (!this.state.get(id)?.running && (await modelIsThere(this.find(id)!)))));
    return ids.filter((_, i) => !here[i]);
  }

  private to(ids: string[]): string {
    return listed(ids.map((id) => this.find(id)!.to));
  }

  private keep(next: Kept): void {
    const text = JSON.stringify(next);
    if (text === JSON.stringify(this.kept)) return;
    this.kept = next;
    if (this.o.file) {
      try {
        mkdirSync(path.dirname(this.o.file), { recursive: true });
        writeFileSync(this.o.file, text);
      } catch {
        // A full disk: it is known until the engine stops, and asked again after.
      }
    }
    this.o.changed?.();
  }
}
