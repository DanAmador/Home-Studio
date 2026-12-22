import { createElement as h, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { holdHandlers, sameNode } from "./held-nodes";

const Button = (_: { label: string; onClick?: () => void; "aria-pressed"?: boolean }) => null;

describe("sameNode", () => {
  it("is true for elements of one type with the same props, whatever made them", () => {
    expect(sameNode(h(Button, { label: "a" }), h(Button, { label: "a" }))).toBe(true);
    expect(sameNode(h("span", null, h(Button, { label: "a" }), "x"), h("span", null, h(Button, { label: "a" }), "x"))).toBe(true);
  });
  it("is false when a word, a key or a type changes", () => {
    expect(sameNode(h(Button, { label: "a" }), h(Button, { label: "b" }))).toBe(false);
    expect(sameNode(h(Button, { label: "a", key: "1" }), h(Button, { label: "a", key: "2" }))).toBe(false);
    expect(sameNode(h(Button, { label: "a" }), h("button", { label: "a" }))).toBe(false);
    expect(sameNode(h("span", null, "a"), h("span", null, "a", "b"))).toBe(false);
  });
  it("takes a handler made anew for a different one", () => {
    expect(sameNode(h(Button, { label: "a", onClick: () => {} }), h(Button, { label: "a", onClick: () => {} }))).toBe(false);
  });
});

describe("holdHandlers", () => {
  const make = (onClick: () => void, pressed: boolean) => h("span", null, h(Button, { label: "a", onClick, "aria-pressed": pressed }));
  it("makes the same node of one made anew, and its handler reaches the latest", () => {
    const latest = new Map<string, (...a: unknown[]) => unknown>();
    const proxies = new Map<string, (...a: unknown[]) => unknown>();
    const calls: string[] = [];
    const one = holdHandlers(make(() => calls.push("first"), false), latest, proxies, "n");
    const two = holdHandlers(make(() => calls.push("second"), false), latest, proxies, "n");
    expect(sameNode(one, two)).toBe(true);
    const onClick = ((one as ReactElement<{ children: ReactElement<{ onClick: () => void }> }>).props.children).props.onClick;
    onClick();
    expect(calls).toEqual(["second"]);
  });
  it("is another node when a value changes", () => {
    const latest = new Map<string, (...a: unknown[]) => unknown>();
    const proxies = new Map<string, (...a: unknown[]) => unknown>();
    expect(sameNode(holdHandlers(make(() => {}, false), latest, proxies, "n"), holdHandlers(make(() => {}, true), latest, proxies, "n"))).toBe(false);
  });
  it("keeps a node's several children as its children, not a list that wants keys", () => {
    const latest = new Map<string, (...a: unknown[]) => unknown>();
    const proxies = new Map<string, (...a: unknown[]) => unknown>();
    const Item = ({ label }: { label: string; onClick?: () => void }) => h("i", null, label);
    const node = holdHandlers(h("span", null, h(Item, { label: "a", onClick: () => {} }), h(Item, { label: "b", onClick: () => {} })), latest, proxies, "n");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(renderToStaticMarkup(node)).toBe("<span><i>a</i><i>b</i></span>");
      expect(error).not.toHaveBeenCalled();
    } finally {
      error.mockRestore();
    }
  });
});
