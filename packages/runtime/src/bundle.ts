import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

/**
 * The runtime as the one script a composition carries (`.hyper/homestudio-cues.js`), built from its
 * source when the engine first needs it, so a composition always gets the runtime this checkout has. `from` is that
 * source, or a `.js` built from it already (a program folder's, 765), which is read as it is.
 */
const scripts = new Map<string, Promise<string>>();

export function runtimeScript(from = path.join(path.dirname(fileURLToPath(import.meta.url)), "index.ts")): Promise<string> {
  let script = scripts.get(from);
  if (!script) {
    script = from.endsWith(".js") ? readFile(from, "utf8") : buildScript(from);
    scripts.set(from, script);
    script.catch(() => scripts.delete(from));
  }
  return script;
}

const buildScript = (from: string): Promise<string> =>
  build({
    entryPoints: [from],
    bundle: true,
    format: "iife",
    target: "es2020",
    write: false,
    legalComments: "none",
    banner: { js: "/* HomeStudio's cue runtime: the camera, the words and the boxes of a composition's cues. Built from packages/runtime. */" },
  }).then((result) => result.outputFiles[0]!.text);
