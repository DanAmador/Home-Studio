/// <reference types="vitest/config" />
import { appendFileSync } from "node:fs";
import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { hfStudioCss } from "./hf-studio-css";
import { pluginImports } from "./plugin-imports";

// The engine owns :4710. The UI talks to its /api and to nothing else.
// HOMESTUDIO_UI_PORT runs a second UI (a worktree's, say) beside the owner's: it reads the running engine
// through its proxy as the engine's own Host, and the engine refuses its writes (their Origin isn't the UI's).
const port = Number(process.env.HOMESTUDIO_UI_PORT) || 4711;
// HOMESTUDIO_ENGINE_PORT: the engine it talks to, when it isn't the owner's (a test engine on a copy of the store).
const engine = Number(process.env.HOMESTUDIO_ENGINE_PORT) || 4710;
// The React Compiler memoizes the components and hooks it can prove safe; the rest it leaves as written (panicThreshold "none").
// HOMESTUDIO_REACT_COMPILER=0 turns it off; HOMESTUDIO_COMPILER_LOG=<file> appends what it compiled and what it left, as JSON lines.
const compiler = process.env.HOMESTUDIO_REACT_COMPILER !== "0";
const compilerLog = process.env.HOMESTUDIO_COMPILER_LOG;
const compilerOptions = {
  panicThreshold: "none",
  // A line that turns react-hooks/exhaustive-deps off (an effect meant to run on less than it reads) isn't a reason to leave its whole
  // component as written: the compiler keeps each hook's own dependency list. Only rules-of-hooks still does.
  eslintSuppressionRules: ["react-hooks/rules-of-hooks"],
  ...(compilerLog
    ? {
        logger: {
          logEvent(filename: string | null, event: { kind: string; fnLoc?: { start: { line: number } }; detail?: unknown; reason?: string }) {
            if (event.kind === "CompileSkip") return;
            appendFileSync(compilerLog, `${JSON.stringify({ file: filename && path.relative(import.meta.dirname, filename), line: event.fnLoc?.start.line, ...event, fnLoc: undefined })}\n`);
          },
        },
      }
    : {}),
};

export default defineConfig(({ command }) => ({
  plugins: [pluginImports(), react(compiler ? { babel: { plugins: [["babel-plugin-react-compiler", compilerOptions]] } } : {}), tailwindcss(), hfStudioCss()],
  // The engine's address behind this dev server's proxy. A built page has none: the engine serves it, on whatever port it runs (`engineAddress`, lib/api.ts).
  define: { "import.meta.env.HOMESTUDIO_ENGINE": JSON.stringify(command === "serve" ? `127.0.0.1:${engine}` : "") },
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") } },
  server: {
    port,
    strictPort: true,
    proxy: { "/api": { target: `http://127.0.0.1:${engine}`, changeOrigin: port !== 4711, ws: true }, "/guide": { target: `http://127.0.0.1:${engine}`, changeOrigin: port !== 4711 } },
  },
  build: {
    rollupOptions: {
      output: {
        // The libraries every page loads, in chunks of their own, so the app's own chunk stays small and caches apart from them.
        manualChunks(id) {
          if (!id.includes("node_modules")) return undefined;
          if (/[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/.test(id)) return "react";
          if (/[\\/]node_modules[\\/](@radix-ui|radix-ui|cmdk)[\\/]/.test(id)) return "radix";
          if (id.includes("@hyperframes")) return "hyperframes";
          // The workflows page alone draws a graph: React Flow, dagre and the d3 pieces under them follow the lazy page's own chunk, not the app's.
          if (/[\\/]node_modules[\\/](@xyflow|@dagrejs|d3-[a-z-]+|classcat)[\\/]/.test(id)) return undefined;
          return "vendor";
        },
      },
    },
  },
  // Logic tests (*.test.ts) and component tests (*.test.tsx, drawn in jsdom by their own `@vitest-environment` line). The end-to-end
  // suite, which opens the built screens on a throwaway store, has its own config: vitest.e2e.config.ts.
  // A plug-in's own tests run with the app's when its folder is there.
  test: { include: ["src/**/*.test.ts", "src/**/*.test.tsx", "../../plugins/*/ui/**/*.test.ts", "../../plugins/*/ui/**/*.test.tsx"] },
}));
