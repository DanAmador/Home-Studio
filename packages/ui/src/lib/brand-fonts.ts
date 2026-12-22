import { useEffect } from "react";

/**
 * The stylesheet for some families, asked of the studio's own engine, which ships the common ones and passes the rest
 * to Google Fonts as the renderer does (`offline.ts` in the engine); null when there is none to ask for.
 */
export function googleFontsHref(families: readonly (string | undefined)[]): string | null {
  const named = [...new Set(families.map((f) => f?.trim()).filter((f): f is string => !!f))];
  if (!named.length) return null;
  return `/api/fonts.css?${named.map((f) => `family=${encodeURIComponent(f).replace(/%20/g, "+")}`).join("&")}`;
}

/** A family to letter in, falling back to the studio's own sans when it hasn't loaded or doesn't exist. */
export const fontStack = (family: string): string => `${JSON.stringify(family.trim())}, ui-sans-serif, system-ui, sans-serif`;

/** Puts the families' stylesheet in the page once, kept for the page's life: a brand kit's lettering shown in the studio. */
export function useGoogleFonts(families: readonly (string | undefined)[]): void {
  const href = googleFontsHref(families);
  useEffect(() => {
    if (!href || document.head.querySelector(`link[data-google-fonts="${CSS.escape(href)}"]`)) return;
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = href;
    link.dataset.googleFonts = href;
    document.head.append(link);
  }, [href]);
}
