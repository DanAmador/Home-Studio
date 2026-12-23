import type { ModelsView } from "@homestudio/contract/api";
import { downloadModel, type ModelDownload, modelIsThere } from "./compositions/transcript";

/** The models a configuration's steps run on: which are here, and the downloads under way, each asked for by name. */
export class ModelShelf {
  private readonly state = new Map<string, { running: boolean; done: number; error: string | null }>();

  constructor(
    private readonly models: ModelDownload[],
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  async view(): Promise<ModelsView> {
    return {
      models: await Promise.all(
        this.models.map(async (m) => {
          const s = this.state.get(m.id);
          return { id: m.id, name: m.name, why: m.why, optional: Boolean(m.optional), bytes: m.bytes, here: !s?.running && (await modelIsThere(m)), running: s?.running ?? false, done: s?.done ?? 0, error: s?.error ?? null };
        }),
      ),
    };
  }

  /** Starts a model's download, or lets the one under way go on. False for a model that isn't on the list. */
  download(id: string): boolean {
    const m = this.models.find((one) => one.id === id);
    if (!m) return false;
    if (this.state.get(id)?.running) return true;
    const s = { running: true, done: 0, error: null as string | null };
    this.state.set(id, s);
    void downloadModel(m, (done) => (s.done = done), undefined, this.fetchFn)
      .catch((e: Error) => {
        const said = `${e.message}${String(e.cause ?? "")}`;
        s.error = /fetch failed|terminated|ENOTFOUND|ECONN|network/i.test(said) ? "The network dropped. What arrived is kept; Retry carries on." : e.message;
      })
      .finally(() => (s.running = false));
    return true;
  }
}
