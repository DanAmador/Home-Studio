/**
 * The plug-ins built into this app (584): each folder `plugins/<id>/` at the repo's root holding a `plugin.json`
 * (`{ id, name, version, about }`) and a `ui/index.ts` that registers what it adds to the screens: its pages
 * (`registerPage`), panels and lanes (`registerPanel`, `registerLane`), and the places and lists of lib/extensions.ts.
 * The folders are read when the app is built, never at run time; without one, nothing loads and the app is the
 * public one. main.tsx imports this first, so everything is registered before the first page opens.
 */
export interface PluginManifest {
  id: string;
  name: string;
  version: string;
  about: string;
}

const manifests = import.meta.glob<PluginManifest>("../../../../plugins/*/plugin.json", { eager: true, import: "default" });
import.meta.glob("../../../../plugins/*/ui/index.ts", { eager: true });

/** The plug-ins this build holds, by their manifests. */
export const PLUGINS: readonly PluginManifest[] = Object.values(manifests);
