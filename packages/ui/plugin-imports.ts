import path from "node:path";
import type { Plugin } from "vite";

// Plug-ins (`plugins/<id>/` at the repo's root, built in when the folder is there): their code imports React, vitest and the
// rest by name, as this package does, but sits outside it, so a name it imports is looked up from here. Without the folder
// there is nothing to look up and the build is the public app alone. The screens' build and both test configs use it.
// HOMESTUDIO_PLUGINS=0 builds that public app although the folder is here: the download (scripts/package.mjs) carries no plug-in.
const plugins = path.resolve(import.meta.dirname, "../../plugins");
const fromHere = path.join(import.meta.dirname, "src/main.tsx");
const loader = path.join(import.meta.dirname, "src/lib/plugin-loader.ts").split(path.sep).join("/");

export function pluginImports(): Plugin {
  return {
    name: "homestudio-plugin-imports",
    enforce: "pre",
    load: (id) => (process.env.HOMESTUDIO_PLUGINS === "0" && id === loader ? "export const PLUGINS = [];" : null),
    async resolveId(id, importer, options) {
      if (!importer || !importer.startsWith(plugins + path.sep) || id.startsWith(".") || id.startsWith("/") || id.startsWith("@/") || id.startsWith("\0")) return null;
      return this.resolve(id, fromHere, { ...options, skipSelf: true });
    },
  };
}
