import { useEffect } from "react";
import type { ProducerThemeSummary } from "@homestudio/contract/api";

/** What applying a theme touches of a document: a link in its head, and its root's dark class and colour scheme. */
export interface ThemeDocument {
  createElement(tag: "link"): { rel: string; href: string; remove(): void };
  head: { append(node: never): void };
  documentElement: { classList: { contains(c: string): boolean; toggle(c: string, on: boolean): void }; style: { colorScheme: string } };
}

/**
 * Puts a producer's theme on the page (HomeStudio#94): its CSS after HomeStudio's, so its variables
 * win, and its colour scheme (shadcn's `dark` class, the browser's `color-scheme`). Answers what
 * takes it all away again, leaving HomeStudio's own look. A producer without one changes nothing.
 */
export function applyTheme(doc: ThemeDocument, theme: ProducerThemeSummary | null): () => void {
  if (!theme) return () => {};
  const root = doc.documentElement;
  const wasDark = root.classList.contains("dark");
  const wasScheme = root.style.colorScheme;
  const link = doc.createElement("link");
  link.rel = "stylesheet";
  link.href = theme.css;
  doc.head.append(link as never);
  root.classList.toggle("dark", theme.scheme === "dark");
  root.style.colorScheme = theme.scheme;
  return () => {
    link.remove();
    root.classList.toggle("dark", wasDark);
    root.style.colorScheme = wasScheme;
  };
}

/** The open producer's theme, on while it's open. */
export function useProducerTheme(theme: ProducerThemeSummary | null | undefined): void {
  const css = theme?.css ?? null;
  const scheme = theme?.scheme ?? null;
  const logo = theme?.logo ?? null;
  useEffect(() => applyTheme(document as unknown as ThemeDocument, css && scheme ? { css, scheme, logo } : null), [css, scheme, logo]);
}
