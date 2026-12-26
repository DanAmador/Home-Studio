import type { MouseEvent, ReactNode } from "react";

/** The one focus ring: yellow, 2 px, off the control. */
export const FOCUS = "outline-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-primary";

/** A time or a length, the only text in the code font. */
export const TIME = "tc type-small font-medium";

/** What opens a row or a card: a link when it has an address, a button when it only acts, plain text when it does neither. */
export type Opens = { href?: string; onSelect?: (e?: MouseEvent) => void; selected?: boolean };

export function Opener({ href, onSelect, selected, className, children }: Opens & { className: string; children: ReactNode }) {
  const current = selected ? "true" : undefined;
  if (href !== undefined) return <a href={href} onClick={onSelect} aria-current={current} className={className}>{children}</a>;
  if (onSelect) return <button type="button" onClick={onSelect} aria-current={current} className={className}>{children}</button>;
  return <span aria-current={current} className={className}>{children}</span>;
}
