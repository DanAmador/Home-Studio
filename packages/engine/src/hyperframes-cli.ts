import { createRequire } from "node:module";
import path from "node:path";
import { runFile, startProgram } from "./processes";

const require = createRequire(import.meta.url);

/** The installed `hyperframes` package's command-line file, found from its own `package.json`: no npx, nothing fetched at run time. */
export function hyperframesBin(): string {
  const pkg = require("hyperframes/package.json") as { bin?: string | Record<string, string> };
  const bin = typeof pkg.bin === "string" ? pkg.bin : pkg.bin?.hyperframes;
  if (!bin) throw new Error("The installed hyperframes package names no command.");
  return path.join(path.dirname(require.resolve("hyperframes/package.json")), bin);
}

/** What starts the HyperFrames CLI with `args`: the running node on the installed package's command file. */
export const hyperframesCommand = (args: string[]): [string, string[]] => [process.execPath, [hyperframesBin(), ...args]];

/** `runFile` of the installed CLI with `args`. */
export const runHyperframes = (args: string[], options: Parameters<typeof runFile>[2], done: Parameters<typeof runFile>[3]) => runFile(...hyperframesCommand(args), options, done);

/** `startProgram` of the installed CLI with `args`. */
export const startHyperframes = (args: string[], o: Parameters<typeof startProgram>[2] = {}) => startProgram(...hyperframesCommand(args), o);
