import type { Configuration } from "./configuration";
import type { Store } from "./store";
import { madeByNow } from "./made-by";

/**
 * A first start (636): a store with no projects file gets the one sample project its configuration names, of its own kind, so a fresh
 * Comedian store shows one sample show and a store of tutorials one sample tutorial. A store that already has a projects file
 * (even an empty one) is never touched, so a project deleted stays deleted. Returns whether it wrote the sample.
 */
export async function seedSample(store: Store, configuration: Configuration): Promise<boolean> {
  const sample = configuration.sample;
  if (!sample) return false;
  if ((await store.readText(FILE)) !== null) return false;
  await store.writeJson(FILE, { projects: { [sample.name]: { madeBy: madeByNow(), picks: [], title: sample.title, kind: sample.kind, createdAt: new Date().toISOString() } } });
  return true;
}

const FILE = "projects.json";
