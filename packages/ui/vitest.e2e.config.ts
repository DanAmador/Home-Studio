import path from "node:path";
import { configDefaults, defineConfig } from "vitest/config";
import { pluginImports } from "./plugin-imports";

/**
 * The suite in parts that run at the same time, each with a studio of its own: `HOMESTUDIO_E2E_PART` names one (ci.yml's jobs do), and
 * without it everything runs. The parts take about as long as each other. A hand test named in no part here runs in "hand-rest", so a new one is never left out.
 */
const HAND = "e2e/hand-*.e2e.ts";
const HAND_PARTS: Record<string, string[]> = {
  "hand-1": ["instant", "whole-edit", "transitions"],
  "hand-2": ["rows", "copy", "text"],
  "hand-3": ["long", "media"],
};
const filesOf = (part: string) => HAND_PARTS[part]!.map((name) => `e2e/hand-${name}.e2e.ts`);
// A plug-in's own cases (757) run when its folder is there.
const ALL = ["e2e/**/*.e2e.ts", "../../plugins/*/e2e/**/*.e2e.ts"];
function partOf(part: string | undefined): { include: string[]; exclude: string[] } {
  if (!part) return { include: ALL, exclude: [] };
  if (part === "screens") return { include: ALL, exclude: [HAND] };
  if (part === "hand-rest") return { include: [HAND], exclude: Object.keys(HAND_PARTS).flatMap(filesOf) };
  if (HAND_PARTS[part]) return { include: filesOf(part), exclude: [] };
  throw new Error(`HOMESTUDIO_E2E_PART=${part} isn't a part: screens, ${Object.keys(HAND_PARTS).join(", ")} or hand-rest.`);
}
const { include, exclude } = partOf(process.env.HOMESTUDIO_E2E_PART);

// The end-to-end suite (`pnpm test:e2e`): global-setup.ts builds the screens, starts an engine on a throwaway store and seeds it;
// e2e/*.e2e.ts open them in Chromium. One file at a time against the one engine, with room for a cold machine's first loads.
export default defineConfig({
  plugins: [pluginImports()],
  // The screens' own alias, for a test that reads their addresses (axe.e2e.ts).
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") } },
  test: {
    include,
    exclude: [...configDefaults.exclude, ...exclude],
    globalSetup: ["e2e/global-setup.ts"],
    fileParallelism: false,
    testTimeout: 90_000,
    hookTimeout: 60_000,
  },
});
