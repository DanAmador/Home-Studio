import type { BrandKit, Connections, PrepModuleEntry, ProducerSummary, WorkflowNode, Worker } from "@homestudio/contract/api";
import { DESTINATIONS, type Destination } from "@/lib/deliveries";

/** One row of Settings' Plug-ins (595): a thing the program is made of, where it came from, and whether it works, with the plain reason. */
const LABEL: Record<string, string> = { unity: "Unity", browser: "Web app", command: "Command" };

export interface PlugRow {
  id: string;
  name: string;
  /** Where it came from, in a few words. */
  source: string;
  /** Null while it is still being read. */
  works: boolean | null;
  why: string;
}


/** A producer: set up from the configuration; it works when its shots folder is there and its worker isn't unreachable. */
export function producerRows(producers: readonly ProducerSummary[], workers: readonly Worker[] | undefined): PlugRow[] {
  return producers.map((p) => {
    const source = `Configuration · ${LABEL[p.adapter] ?? p.adapter}`;
    if (!p.shotsDirExists) return { id: p.id, name: p.name, source, works: false, why: `Its shots folder isn't there: ${p.shotsDir}` };
    const worker = workers?.find((w) => w.producer === p.id);
    if (worker?.state === "unreachable") return { id: p.id, name: p.name, source, works: false, why: `Its ${p.worker} can't be reached` };
    return { id: p.id, name: p.name, source, works: workers ? true : null, why: workers ? "Folder found" : "Checking its worker…" };
  });
}

/** A step: built in, or a part a prep module ships. `runs` is the engine's own answer for this machine. */
export function stepRows(nodes: readonly WorkflowNode[], modules: readonly PrepModuleEntry[] | undefined): PlugRow[] {
  const module = (id: string) => modules?.find((m) => m.id === id);
  return nodes
    .filter((n) => n.prepPart || !n.hidden)
    .map((n) => {
      const m = n.prepPart ? module(n.id) : undefined;
      const source = n.prepPart ? (m && !m.builtin ? `Get ready module · ${m.dir}` : "Get ready module · built in") : n.from === "configuration" ? "Configuration" : "Built in";
      const runs = n.runs ?? m?.runs ?? null;
      return { id: n.id, name: n.name, source, works: runs ? runs.ok : true, why: runs ? (runs.ok ? "Runs on this machine" : runs.why) : "Runs on this machine" };
    });
}

/** Destinations, for Settings' Plug-ins, which only the owner sees: YouTube connects from Settings; the others say they can't yet. */
export function destinationRows(connections: Connections | undefined, failed: boolean, offered: readonly Destination[] = DESTINATIONS): PlugRow[] {
  return offered.flatMap<PlugRow>((d): PlugRow[] => {
    const source = "Built in";
    if (d.id !== "youtube") return [{ id: d.id, name: d.name, source, works: false, why: "Can't be connected from the studio yet" }];
    if (failed) return [{ id: d.id, name: d.name, source, works: false, why: "Its connection can't be read" }];
    if (!connections) return [{ id: d.id, name: d.name, source, works: null, why: "Checking…" }];
    if (!connections.youtube) return [];
    const state = connections.youtube.state;
    if (state === "no-credentials") return [{ id: d.id, name: d.name, source, works: false, why: "No OAuth client set (HOMESTUDIO_YOUTUBE_CLIENT_ID and _SECRET)" }];
    if (state === "disconnected") return [{ id: d.id, name: d.name, source, works: false, why: "Not connected yet" }];
    return [{ id: d.id, name: d.name, source, works: true, why: "Connected" }];
  });
}

/** Panels: the screens a producer brings with its own module. */
export function panelRows(producers: readonly ProducerSummary[], moduleError: { producer: string | undefined; error: string | null }): PlugRow[] {
  return producers
    .filter((p) => p.module)
    .map((p) => {
      const bad = moduleError.producer === p.id && moduleError.error;
      return { id: p.id, name: `${p.name} panel`, source: `Producer · ${p.module}`, works: bad ? false : true, why: bad ? `Didn't load: ${moduleError.error}` : "Loads with its producer" };
    });
}

/** Looks: the brand kits saved in the store. */
export function lookRows(brands: readonly BrandKit[] | undefined): PlugRow[] {
  return (brands ?? []).map((b) => ({ id: b.id, name: b.name, source: "Store · brands", works: true, why: b.tagline ?? "Ready to apply" }));
}
