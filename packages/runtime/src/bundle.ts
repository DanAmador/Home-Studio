import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

/**
 * The runtime as the one script a composition carries (`.hyper/homestudio-cues.js`), built from its
 * source when the engine first needs it, so a composition always gets the runtime this checkout has. `from` is that
 * source, or a `.js` built from it already (a program folder's, 765), which is read as it is.
 */
export const runtimeScript = (from = beside("index.ts")): Promise<string> => scriptOf(from, buildCues);

/**
 * three.js (the WebGPU build, at the version package.json pins) as the one plain script a composition with a 3D scene carries
 * (`.hyper/three-gpu.js`): `three.ts` built the same way, or a program folder's `.js`.
 */
export const threeScript = (from = beside("three.ts")): Promise<string> => scriptOf(from, buildThree);

const beside = (file: string) => path.join(path.dirname(fileURLToPath(import.meta.url)), file);

const scripts = new Map<string, Promise<string>>();

function scriptOf(from: string, make: (from: string) => Promise<string>): Promise<string> {
  let script = scripts.get(from);
  if (!script) {
    script = from.endsWith(".js") ? readFile(from, "utf8") : make(from);
    scripts.set(from, script);
    script.catch(() => scripts.delete(from));
  }
  return script;
}

const buildCues = (from: string): Promise<string> =>
  build({
    entryPoints: [from],
    bundle: true,
    format: "iife",
    target: "es2020",
    write: false,
    legalComments: "none",
    banner: { js: "/* HomeStudio's cue runtime: the camera, the words and the boxes of a composition's cues. Built from packages/runtime. */" },
  }).then((result) => result.outputFiles[0]!.text);

const buildThree = (from: string): Promise<string> =>
  build({
    entryPoints: [from],
    bundle: true,
    format: "iife",
    target: "es2022",
    minify: true,
    write: false,
    // three's licence asks to go with every copy.
    legalComments: "inline",
    banner: { js: "/* three.js for a composition's 3D scenes, as window.THREE and window.TSL. Copyright 2010-2026 three.js authors, MIT licence. Built from packages/runtime. */" },
    plugins: [
      {
        // The add-ons import "three", the WebGL build: they get the WebGPU one, so the script holds three once.
        name: "one-three",
        setup: (b) => b.onResolve({ filter: /^three$/ }, (a) => b.resolve("three/webgpu", { kind: a.kind, resolveDir: a.resolveDir })),
      },
    ],
  }).then((result) => result.outputFiles[0]!.text);
