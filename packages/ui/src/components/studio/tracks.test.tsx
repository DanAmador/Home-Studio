// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Film } from "lucide-react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Timeline } from "../recipe-editor/timeline";
import { StudioDnd } from "./timeline-dnd";
import { ClipRow, CueRows, type TrackClip, type TrackCue } from "./tracks";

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

describe("an edge let go before its last move is drawn (829)", () => {
  it("is where the hand let go, a clip's end and a cue's", async () => {
    const [onRetrim, onRetime] = [vi.fn(), vi.fn()];
    const clip: TrackClip = { key: "a", label: "A", from: 0, to: 300, room: { before: 0, after: 0 } };
    const cue = { key: "s:c", kind: "text", from: 30, to: 90, label: "Title" } as TrackCue;
    await act(async () => {
      root.render(
        <StudioDnd>
          <Timeline frames={300} fps={30} playhead={0} seek={vi.fn()} zoom={1} gutter={148}>
            <ClipRow clips={[clip]} selected={null} onPick={vi.fn()} onRetrim={onRetrim} icon={Film} title="Scenes" />
            <CueRows cues={[cue]} selected={null} onPick={vi.fn()} onRetime={onRetime} icon={Film} title="Text" />
          </Timeline>
        </StudioDnd>,
      );
    });
    const pxPerFrame = (parseFloat(host.querySelector<HTMLElement>('[data-clip="a"]')!.style.width) + 2) / 300;
    for (const edge of ['[role="separator"][aria-label*="end ("]', '[data-cue-edge="end"]']) {
      const el = host.querySelector<HTMLElement>(edge)!;
      const at = (type: string, frames: number) => el.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, clientX: 500 + frames * pxPerFrame, metaKey: true }));
      // No frame is drawn between them.
      await act(async () => void (at("pointerdown", 0), at("pointermove", -10), at("pointermove", -30), at("pointerup", -30)));
    }
    expect(onRetrim).toHaveBeenCalledExactlyOnceWith(clip, 270);
    expect(onRetime).toHaveBeenCalledExactlyOnceWith(cue, 30, 60);
  });
});

describe("a cue's edges from the keyboard (763)", () => {
  it("moves an end by a frame with the arrows, ten with ⇧, each edge a sibling of the cue's button", async () => {
    const cue = { key: "s:c", kind: "text", from: 30, to: 90, label: "Title" } as TrackCue;
    const onRetime = vi.fn();
    await act(async () => {
      root.render(
        <StudioDnd>
          <Timeline frames={900} fps={30} playhead={0} seek={vi.fn()} zoom={1} gutter={148}>
            <CueRows cues={[cue]} selected={null} onPick={vi.fn()} onRetime={onRetime} icon={Film} title="Text" />
          </Timeline>
        </StudioDnd>,
      );
    });
    const press = async (edge: string, key: string, shiftKey = false) => {
      const el = host.querySelector<HTMLElement>(`[data-cue-edge="${edge}"]`)!;
      expect(el.tabIndex).toBe(0);
      expect(el.parentElement!.closest('[role="button"], button')).toBeNull();
      await act(async () => void el.dispatchEvent(new KeyboardEvent("keydown", { key, shiftKey, bubbles: true, cancelable: true })));
      return onRetime.mock.lastCall!.slice(1);
    };
    expect(await press("start", "ArrowLeft")).toEqual([29, 90]);
    expect(await press("end", "ArrowRight", true)).toEqual([30, 100]);
  });
});
