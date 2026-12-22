import { cloneElement, isValidElement, type ReactElement, type ReactNode, useRef } from "react";

/**
 * Nodes a page makes anew each render (a button with its tooltip), kept as the same element for as long as
 * they draw the same, so what holds them can skip them.
 */

/** Whether two nodes draw the same: elements of one type and key whose props are the same values (functions by identity), children the same. */
export function sameNode(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => sameNode(x, b[i]));
  if (isValidElement(a) && isValidElement(b)) {
    if (a.type !== b.type || a.key !== b.key) return false;
    const pa = a.props as Record<string, unknown>;
    const pb = b.props as Record<string, unknown>;
    const keys = Object.keys(pa);
    return keys.length === Object.keys(pb).length && keys.every((k) => k in pb && sameNode(pa[k], pb[k]));
  }
  // A plain object (a style, an aria map): one level, by value.
  if (a && b && typeof a === "object" && typeof b === "object" && Object.getPrototypeOf(a) === Object.prototype && Object.getPrototypeOf(b) === Object.prototype) {
    const ka = Object.keys(a);
    return ka.length === Object.keys(b).length && ka.every((k) => k in b && Object.is((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
  }
  return false;
}

type Fn = (...args: unknown[]) => unknown;

/**
 * `node` with each handler in it (every function prop of an element, `ref` and render props aside) swapped for
 * one function per place that calls the latest the page made: what the handlers are called with, and what
 * they read, stay current while the node reads as the same one.
 */
export function holdHandlers(node: ReactNode, latest: Map<string, Fn>, proxies: Map<string, Fn>, path: string): ReactNode {
  if (Array.isArray(node)) return node.map((n, i) => holdHandlers(n as ReactNode, latest, proxies, `${path}.${i}`));
  if (!isValidElement(node)) return node;
  const props = node.props as Record<string, unknown>;
  let next: Record<string, unknown> | null = null;
  // A written element's children (JSX with several) are not a list that needs keys; handed back as one array they would be one.
  let spread: ReactNode[] | null = null;
  for (const [k, v] of Object.entries(props)) {
    let held = v;
    if (typeof v === "function" && k !== "ref" && /^on[A-Z]/.test(k)) {
      const id = `${path}:${k}`;
      latest.set(id, v as Fn);
      let proxy = proxies.get(id);
      if (!proxy) {
        proxy = (...args) => latest.get(id)!(...args);
        proxies.set(id, proxy);
      }
      held = proxy;
    } else if (isValidElement(v) || Array.isArray(v)) held = holdHandlers(v as ReactNode, latest, proxies, `${path}:${k}`);
    if (held !== v) {
      if (k === "children" && Array.isArray(held)) spread = held as ReactNode[];
      else (next ??= { ...props })[k] = held;
    }
  }
  if (spread) {
    const { children: _children, ...rest } = next ?? props;
    return cloneElement(node as ReactElement<Record<string, unknown>>, rest, ...spread);
  }
  return next ? cloneElement(node as ReactElement<Record<string, unknown>>, next) : node;
}

/**
 * `useSameNode` for a node made of buttons whose `onClick`s are closures the page makes anew each render (the
 * comments' tool): each handler is held (holdHandlers), so the node is the same one until a word on it changes.
 */
export function useHeldNode(node: ReactNode): ReactNode {
  const held = useRef({ latest: new Map<string, Fn>(), proxies: new Map<string, Fn>(), last: null as ReactNode });
  const h = held.current;
  const next = holdHandlers(node, h.latest, h.proxies, "n");
  if (h.last !== null && sameNode(h.last, next)) return h.last;
  h.last = next;
  return next;
}

/**
 * `node` as the last render made it when it draws the same, so what holds it can skip it: a page makes
 * its nodes anew each render (a button with its tooltip), and a pick would draw each one again.
 */
export function useSameNode(node: ReactNode): ReactNode {
  const last = useRef(node);
  if (last.current !== node && sameNode(last.current, node)) return last.current;
  last.current = node;
  return node;
}
