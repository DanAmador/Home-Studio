import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import postcss, { type Rule } from "postcss";
import type { Plugin } from "vite";

/**
 * HyperFrames Studio's stylesheet, held to its own parts of the page (ADR 0006). `@hyperframes/studio` ships one
 * compiled Tailwind v4 sheet: its preflight, its `:root` theme and unlayered utilities would restyle all of
 * HomeStudio. Imported as `virtual:hf-studio.css`, every rule applies only inside an element with the class
 * `hf-studio` (where HomeStudio mounts its inspector and canvas) or a Base UI portal (its popovers, put in
 * `<body>`; HomeStudio's own popovers are Radix's), and its root rules land on those.
 */
export const SCOPE = ":is(.hf-studio, [data-base-ui-portal])";
const ROOT = /^(?::root|html|:host|body)(?![\w-])/;

/** One selector of the sheet, made to apply only inside the scope. */
export function scoped(selector: string): string {
  const s = selector.trim();
  if (ROOT.test(s)) return s.replace(ROOT, SCOPE);
  return `${SCOPE} ${s}`;
}

/** The sheet with each style rule held to the scope; keyframes, font faces and @property stay as they are. */
export function scopeSheet(css: string): string {
  const root = postcss.parse(css);
  root.walkRules((rule: Rule) => {
    if (rule.parent?.type === "atrule" && /keyframes$/i.test((rule.parent as { name: string }).name)) return;
    // The studio's page: its background, margins and clipping would land on each scope, over HomeStudio's picture.
    if (rule.selectors.every((s) => s.trim() === "body")) rule.walkDecls(/^(background|margin|padding|overflow)/, (d) => void d.remove());
    rule.selectors = rule.selectors.map(scoped);
  });
  return root.toString();
}

const ID = "virtual:hf-studio.css";

export function hfStudioCss(): Plugin {
  const require = createRequire(import.meta.url);
  return {
    name: "homestudio:hf-studio-css",
    resolveId: (id) => (id === ID ? `\0${ID}` : undefined),
    load(id) {
      if (id !== `\0${ID}`) return undefined;
      const file = require.resolve("@hyperframes/studio/styles.css");
      this.addWatchFile(file);
      return scopeSheet(readFileSync(file, "utf8"));
    },
  };
}
