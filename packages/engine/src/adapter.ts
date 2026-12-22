import type { Producer } from "@homestudio/contract";
import type { ResolvedProducer } from "./config";

/**
 * A platform HomeStudio can film. The engine names none: each configured producer names its
 * adapter by key (`"adapter": "unity"`), and whoever starts the engine registers the adapters
 * under those keys. HomeStudio's own `main.ts` registers `browser`, `command` and its plug-ins'; a shell adds its own.
 */
export interface Adapter {
  /** The Producer for one configured producer. Its `settings` are the config entry's other keys, for the adapter to read. */
  create(producer: ResolvedProducer): Producer;
  /** What films for its producers, named for people: "live Editor", "browser". The engine says "worker" when it has none. */
  worker?: string;
  /** What kind of producer it is, in plain words for Settings ("Unity", "Web app", "Command"). Falls back to the adapter key. */
  label?: string;
}

export type Adapters = Readonly<Record<string, Adapter>>;
