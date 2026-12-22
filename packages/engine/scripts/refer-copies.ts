import { parseArgs } from "node:util";
import { referCopies } from "../src/compositions/footage";
import { CompositionFolders } from "../src/compositions/record";
import { loadConfig } from "../src/config";
import { Store } from "../src/store";

/**
 * One-time: points the footage of compositions made before references (ADR 0005, HomeStudio#192) at their producer's shots and drops
 * the copies that match them, byte for byte. Copies that match nothing stay and are listed.
 *
 *   pnpm --filter @homestudio/engine refer-copies [name…]                 what it would do, changing nothing
 *   pnpm --filter @homestudio/engine refer-copies --apply [name…]         does it
 *   … --store <dir>                                                       a copy of the store, to try it on first
 *
 * Run it with the engine stopped (its Undo would bring back a path to a copy that is gone), and on a copy of the store first.
 */
const { values, positionals } = parseArgs({ allowPositionals: true, options: { apply: { type: "boolean" }, store: { type: "string" } } });
const config = await loadConfig();
const store = new Store(values.store ?? config.store);
const folders = new CompositionFolders(store, (id) => config.producers.find((p) => p.id === id) ?? null, {} as never, config.ffmpeg, () => Promise.reject(new Error("not read here")));
console.log(`${values.apply ? "Applying to" : "Dry run on"} ${store.root}`);
for (const name of positionals.length ? positionals : await folders.folders()) {
  const report = await referCopies(folders, name, !!values.apply).catch((e: Error) => ({ composition: name, pointed: [], kept: [{ slot: "-", why: e.message }] }));
  if (!report.pointed.length && !report.kept.length) continue;
  console.log(`\n${name}`);
  for (const p of report.pointed) console.log(`  ${values.apply ? "pointed" : "would point"} ${p.slot} at ${p.producer}/${p.shot}`);
  for (const k of report.kept) console.log(`  kept ${k.slot}: ${k.why}`);
}
