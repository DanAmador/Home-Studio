// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Film } from "lucide-react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Timeline } from "../recipe-editor/timeline";
import { StudioDnd } from "./timeline-dnd";
import { ClipRow, type TrackClip } from "./tracks";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  // jsdom has no ResizeObserver or pointer capture; minimal stubs let Timeline and ClipRow measure and drag.
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  HTMLElement.prototype.setPointerCapture = vi.fn();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("ClipRow scene head trim (753)", () => {
  it("drags the scene head 14 s later and invokes onRetrimHead with the 14 s frame", async () => {
    const fps = 30;
    const frames = 30 * fps; // 30 s composition
    const clip: TrackClip = {
      key: "scene-1",
      label: "Scene 1",
      from: 0,
      to: frames,
      room: { before: 0, after: 0 },
    };
    const onRetrimHead = vi.fn();

    await act(async () => {
      root.render(
        <StudioDnd>
          <Timeline frames={frames} fps={fps} playhead={0} seek={vi.fn()} zoom={1} gutter={148}>
            <ClipRow clips={[clip]} selected={null} onPick={vi.fn()} onRetrimHead={onRetrimHead} icon={Film} title="Scenes" />
          </Timeline>
        </StudioDnd>,
      );
    });

    const sep = host.querySelector<HTMLElement>('[role="separator"][aria-label*="head"]');
    expect(sep).not.toBeNull();
    // Clip width in Timeline at zoom=1 with default plotW (fallback 900 - 148 - 24 = 728 px, or compute from clip's rendered width).
    const btn = host.querySelector<HTMLElement>('[data-clip="scene-1"]')!;
    const clipWidth = parseFloat(btn.style.width) + 2;
    const pxPerFrame = clipWidth / frames;
    const deltaFrames = 14 * fps; // 420 frames = 14 s
    const dx = deltaFrames * pxPerFrame;

    await act(async () => {
      sep!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerId: 1, clientX: 100 }));
    });
    await act(async () => {
      sep!.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerId: 1, clientX: 100 + dx, metaKey: true }));
    });
    await act(async () => {
      sep!.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerId: 1, clientX: 100 + dx, metaKey: true }));
    });

    expect(onRetrimHead).toHaveBeenCalledTimes(1);
    const [, nextFrame] = onRetrimHead.mock.calls[0]!;
    expect(nextFrame / fps).toBeCloseTo(14, 1);
  });
});
