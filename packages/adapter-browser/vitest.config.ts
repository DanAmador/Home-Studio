import { defineConfig } from "vitest/config";

// A recipe module loads through tsx and the film opens Chromium: on a busy machine the 5 s default failed them on load, not on what they assert.
export default defineConfig({ test: { include: ["test/**/*.test.ts"], setupFiles: ["test/setup.ts"], testTimeout: 60_000, hookTimeout: 60_000 } });
