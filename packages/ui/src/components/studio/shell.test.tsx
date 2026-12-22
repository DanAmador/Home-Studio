// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StudioShell } from "./shell";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  localStorage.clear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

describe("the timeline separator from the keyboard", () => {
  it("is focusable and resizes with the arrow keys, Home and End, and remembers the height", async () => {
    localStorage.setItem("homestudio:studio:timeline", "300");
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(1000);
    await act(async () => root.render(<StudioShell top={null} library={null} monitor={null} inspector={null} timeline={null} />));
    const separator = host.querySelector<HTMLElement>('[role="separator"]')!;
    separator.focus();
    expect(document.activeElement).toBe(separator);
    const press = async (key: string, shiftKey = false) => {
      await act(async () => {
        document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, shiftKey, bubbles: true, cancelable: true }));
      });
      return Number(separator.getAttribute("aria-valuenow"));
    };
    expect(await press("ArrowUp")).toBe(316);
    expect(await press("ArrowDown")).toBe(300);
    expect(await press("ArrowUp", true)).toBe(364);
    expect(localStorage.getItem("homestudio:studio:timeline")).toBe("364");
    expect(host.querySelector<HTMLElement>(".grid")!.style.getPropertyValue("--tl")).toBe("364px");
    expect(await press("Home")).toBe(150);
    expect(await press("ArrowDown")).toBe(150);
    expect(await press("End")).toBe(740);
  });
});
