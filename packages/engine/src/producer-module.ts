import { stat } from "node:fs/promises";
import path from "node:path";
import { build } from "esbuild";
import type { ProducerModule } from "@homestudio/contract/module";
import type { ResolvedProducer } from "./config";

/** A producer module that won't bundle: its file is missing, or esbuild says why. */
export class ModuleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ModuleError";
  }
}

const mtimeOf = async (file: string) => (await stat(file).catch(() => null))?.mtimeMs ?? -1;

/**
 * Producer modules (`CONTEXT.md`), bundled for the browser with esbuild when first asked for, and
 * again only once one of the files that went into the bundle changes. The module imports only types
 * from HomeStudio, through a path alias in its own tsconfig, so the bundle carries none of it.
 */
export class ModuleBundles {
  private readonly built = new Map<string, { inputs: Map<string, number>; text: string }>();

  /** The bundled module, or null for a producer that names none. Throws ModuleError when it won't bundle. */
  async bundle(producer: ResolvedProducer): Promise<string | null> {
    const entry = producer.module;
    if (!entry) return null;
    if (!entry.startsWith(producer.path + path.sep)) throw new ModuleError(`${producer.id}'s module ${entry} isn't inside its folder.`);
    const hit = this.built.get(producer.id);
    if (hit && (await this.unchanged(hit.inputs))) return hit.text;
    if ((await mtimeOf(entry)) < 0) throw new ModuleError(`${producer.id}'s module ${path.relative(producer.path, entry)} isn't there.`);

    try {
      const result = await build({
        entryPoints: [entry],
        absWorkingDir: producer.path,
        bundle: true,
        format: "esm",
        platform: "browser",
        target: "es2022",
        write: false,
        metafile: true,
        logLevel: "silent",
        legalComments: "none",
        banner: { js: `/* ${producer.id}'s producer module, bundled by HomeStudio from ${path.relative(producer.path, entry)}. */` },
      });
      const inputs = new Map<string, number>();
      for (const input of Object.keys(result.metafile.inputs)) {
        const file = path.resolve(producer.path, input);
        inputs.set(file, await mtimeOf(file));
      }
      const text = result.outputFiles[0]!.text;
      this.built.set(producer.id, { inputs, text });
      return text;
    } catch (error) {
      const errors = (error as { errors?: { text: string; location?: { file: string; line: number } | null }[] }).errors;
      const said = errors?.map((e) => (e.location ? `${e.location.file}:${e.location.line}: ${e.text}` : e.text)).join("; ");
      throw new ModuleError(`${producer.id}'s module didn't bundle: ${said || (error instanceof Error ? error.message : String(error))}`);
    }
  }

  /**
   * The module itself, in the engine's own process: what reads older text forms (`readText`) is the
   * same code the editor runs. Null for a producer that names none. Imported again only when its bundle changed.
   */
  async load(producer: ResolvedProducer): Promise<ProducerModule | null> {
    const text = await this.bundle(producer);
    if (text === null) return null;
    const hit = this.loaded.get(producer.id);
    if (hit?.text === text) return hit.module;
    const module = (await import(`data:text/javascript;base64,${Buffer.from(text).toString("base64")}`)) as ProducerModule;
    this.loaded.set(producer.id, { text, module });
    return module;
  }

  private readonly loaded = new Map<string, { text: string; module: ProducerModule }>();

  private async unchanged(inputs: Map<string, number>): Promise<boolean> {
    for (const [file, mtime] of inputs) if ((await mtimeOf(file)) !== mtime) return false;
    return true;
  }
}
