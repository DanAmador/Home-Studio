import { availableParallelism } from "node:os";
import path from "node:path";
import { defineConfig } from "vitest/config";

const contractDir = path.resolve(import.meta.dirname, "../contract");
const runtimeDir = path.resolve(import.meta.dirname, "../runtime");

export default defineConfig({
  resolve: {
    alias: [
      { find: /^@homestudio\/contract$/, replacement: path.join(contractDir, "src/index.ts") },
      { find: /^@homestudio\/contract\/schema$/, replacement: path.join(contractDir, "schema/homestudio.schema.json") },
      { find: /^@homestudio\/contract\/(.+)$/, replacement: path.join(contractDir, "src/$1.ts") },
      { find: /^@homestudio\/runtime$/, replacement: path.join(runtimeDir, "src/index.ts") },
      { find: /^@homestudio\/runtime\/(.+)$/, replacement: path.join(runtimeDir, "src/$1.ts") },
    ],
  },
  test: {
    include: ["test/**/*.test.ts"],
    globalSetup: ["test/global-setup.ts"],
    setupFiles: ["test/setup.ts"],
    // Most files stand up an engine over a temp store, and some run ffmpeg or HyperFrames' lint through npx.
    // Under a busy machine those take several seconds (the slowest passing test ran 5.4 s on an idle one), so
    // the default 5 s failed them on load, not on what they assert. 30 s still catches a test that hangs.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    // Each file runs its own engine and temp store. Half the cores, not all but one, so files don't starve one
    // another of CPU and memory; the wall clock is set by the longest file, not by how many run beside it.
    maxWorkers: Math.max(2, Math.floor(availableParallelism() / 2)),
  },
});
