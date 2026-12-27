// @vitest-environment jsdom
import { expect, it } from "vitest";
import { paintSeeks } from "./films";

/** A film whose painted frames the test hands out, as the browser would. */
function film() {
  const el = document.body.appendChild(document.createElement("video"));
  let ask: VideoFrameRequestCallback | null = null;
  let asked = 0;
  const state = { at: 0, paused: true, seeking: false };
  Object.defineProperties(el, {
    currentTime: { get: () => state.at },
    paused: { get: () => state.paused },
    seeking: { get: () => state.seeking },
    requestVideoFrameCallback: { value: (cb: VideoFrameRequestCallback) => (asked++, (ask = cb), 1) },
  });
  return {
    seek(to: number) {
      state.at = to;
      el.dispatchEvent(new Event("seeking"));
    },
    paint(at: number) {
      const cb = ask;
      ask = null;
      cb?.(0, { mediaTime: at } as VideoFrameCallbackMetadata);
    },
    play: () => (state.paused = false),
    asks: () => ask !== null,
    asked: () => asked,
  };
}

it("asks for the frame a film was taken to until that one is painted, not one before it", () => {
  paintSeeks(document);
  const f = film();
  f.seek(2.94);
  f.seek(2);
  expect(f.asked()).toBe(1);
  f.paint(2.94);
  expect(f.asks()).toBe(true);
  f.paint(2);
  expect(f.asks()).toBe(false);
  f.seek(5);
  expect(f.asks()).toBe(true);
});

it("stops asking once the film plays", () => {
  const f = film();
  f.seek(2);
  f.play();
  f.paint(2.5);
  expect(f.asks()).toBe(false);
});
