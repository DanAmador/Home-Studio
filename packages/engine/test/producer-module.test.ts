import { mkdir, mkdtemp, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { ResolvedProducer } from "../src/config";
import { resolveConfig } from "../src/config";
import { ModuleBundles, ModuleError } from "../src/producer-module";
import { createEngine } from "../src/server";
import { UNITY, makeStore } from "./fixtures";

/** A producer folder whose module imports a helper of its own and only types from HomeStudio, as a producer's would. */
async function producerWithModule(source = "export const hints = { words: () => ({ label: greet('cover') }) };") {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), "homestudio-module-")));
  await mkdir(path.join(dir, "video", "homestudio"), { recursive: true });
  await writeFile(path.join(dir, "video", "homestudio", "greet.ts"), "export const greet = (name: string) => `Hello ${name}`;\n");
  await writeFile(
    path.join(dir, "video", "homestudio", "index.ts"),
    `import type { ProducerModule } from "@homestudio/contract/module";\nimport { greet } from "./greet";\n${source}\nexport default {} satisfies ProducerModule;\n`,
  );
  const producer: ResolvedProducer = { id: "p", name: "p", path: dir, adapter: "unity", shotsDir: path.join(dir, "video", "shots"), module: path.join(dir, "video", "homestudio", "index.ts"), settings: {} };
  return { dir, producer };
}

describe("producer modules", () => {
  it("bundle for the browser with the producer's own imports, and none of HomeStudio's", async () => {
    const { producer } = await producerWithModule();
    const text = (await new ModuleBundles().bundle(producer))!;
    expect(text).toContain("Hello ");
    expect(text).toMatch(/export\s*\{/);
    expect(text).not.toContain("@homestudio/contract");
  });

  it("are bundled again only once a file that went into them changes", async () => {
    const { dir, producer } = await producerWithModule();
    const bundles = new ModuleBundles();
    const first = await bundles.bundle(producer);
    expect(await bundles.bundle(producer)).toBe(first);
    await new Promise((r) => setTimeout(r, 20));
    await writeFile(path.join(dir, "video", "homestudio", "greet.ts"), "export const greet = (name: string) => `Hi ${name}`;\n");
    expect(await bundles.bundle(producer)).toContain("Hi ");
  });

  it("say why one won't bundle, and answer nothing for a producer without one", async () => {
    const { producer } = await producerWithModule("export const hints = {");
    await expect(new ModuleBundles().bundle(producer)).rejects.toThrow(ModuleError);
    await expect(new ModuleBundles().bundle({ ...producer, module: null })).resolves.toBeNull();
  });

  it("are named in the config, relative to the producer, and served to the UI; a broken one answers 422, not a crash", async () => {
    const { dir } = await producerWithModule();
    const config = resolveConfig({ port: 80, store: await makeStore(), producers: [{ id: "p", adapter: "unity", path: dir, module: "video/homestudio/index.ts" }, { id: "q", adapter: "unity", path: dir }] }, dir);
    expect(config.producers.map((p) => [p.module, p.settings])).toEqual([[path.join(dir, "video", "homestudio", "index.ts"), {}], [null, {}]]);
    const engine = await createEngine({ config, adapters: UNITY });
    try {
      expect((await engine.app.inject({ url: "/api/producers" })).json()).toMatchObject([{ id: "p", module: "/api/producers/p/module.js" }, { id: "q", module: null }]);
      const served = await engine.app.inject({ url: "/api/producers/p/module.js" });
      expect([served.statusCode, served.headers["content-type"]]).toEqual([200, "text/javascript; charset=utf-8"]);
      expect((await engine.app.inject({ url: "/api/producers/q/module.js" })).statusCode).toBe(404);
      await writeFile(path.join(dir, "video", "homestudio", "index.ts"), "export const hints = {");
      expect((await engine.app.inject({ url: "/api/producers/p/module.js" })).json()).toMatchObject({ error: "module_failed" });
    } finally {
      await engine.close();
    }
  });
});
