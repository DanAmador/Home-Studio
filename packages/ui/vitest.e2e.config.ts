import path from "node:path";
import { defineConfig } from "vitest/config";
import { pluginImports } from "./plugin-imports";

// The end-to-end suite (`pnpm test:e2e`): global-setup.ts builds the screens, starts an engine on a throwaway store and seeds it;
// e2e/*.e2e.ts open them in Chromium. One file at a time against the one engine, with room for a cold machine's first loads.
export default defineConfig({
  plugins: [pluginImports()],
  // The screens' own alias, for a test that reads their addresses (axe.e2e.ts).
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") } },
  test: {
    // A plug-in's own cases (757) run when its folder is there.
    include: ["e2e/**/*.e2e.ts", "../../plugins/*/e2e/**/*.e2e.ts"],
    globalSetup: ["e2e/global-setup.ts"],
    fileParallelism: false,
    testTimeout: 90_000,
    hookTimeout: 60_000,
  },
});
