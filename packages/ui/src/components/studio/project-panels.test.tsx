// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@hyperframes/player", () => ({}));

import { HfPlayer, type PlayerElement } from "./project-panels";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class FakePlayer extends HTMLElement {
  currentTime = 0;
  paused = true;
  iframeElement: HTMLIFrameElement | null = null;
  seeks: number[] = [];
  seek(t: number) {
    this.seeks.push(t);
  }
  play() {
    this.paused = false;
  }
  pause() {
    this.paused = true;
  }
}

beforeAll(() => {
  if (!customElements.get("hyperframes-player")) {
    customElements.define("hyperframes-player", FakePlayer);
  }
});

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const emit = (el: FakePlayer, type: "ready" | "painted" | "timeupdate" | "seeked", time?: number) => {
  if (time !== undefined) el.currentTime = time;
  el.dispatchEvent(new Event(type));
};

describe("HfPlayer playhead settling", () => {
  it("ignores a stale timeupdate of 0 after ready and a seek to 6, then reports 6", async () => {
    const seen: number[] = [];
    let handed: PlayerElement | null = null;
    await act(async () =>
      root.render(
        <HfPlayer
          src="/api/compositions/demo/files/index.html"
          width={320}
          height={180}
          startAt={{ current: 0 }}
          onTime={(t) => seen.push(t)}
          onPlayer={(p) => (handed = p)}
        />,
      ),
    );
    const el = host.querySelector("hyperframes-player") as FakePlayer;
    emit(el, "ready");
    expect(handed).toBe(el);

    handed!.seek(6);
    expect(el.seeks).toEqual([6]);

    // Stale timeupdate of 0 arrives before the seek lands: must never show 0.
    emit(el, "timeupdate", 0);
    expect(seen).toEqual([]);

    // Seek lands at 6: now reported.
    emit(el, "timeupdate", 6);
    expect(seen).toEqual([6]);
    expect(seen).not.toContain(0);
  });

  it("holds out a stale 0 after ready when the playhead was already moved before ready", async () => {
    const seen: number[] = [];
    const startAt = { current: 6 };
    await act(async () =>
      root.render(
        <HfPlayer
          src="/api/compositions/demo/files/index.html"
          width={320}
          height={180}
          startAt={startAt}
          onTime={(t) => seen.push(t)}
        />,
      ),
    );
    const el = host.querySelector("hyperframes-player") as FakePlayer;
    // Any timeupdate before ready is ignored.
    emit(el, "timeupdate", 0);
    expect(seen).toEqual([]);

    // Ready seeks to startAt (6); stale 0 right after ready is ignored until 6 lands.
    emit(el, "ready");
    expect(el.seeks).toEqual([6]);
    emit(el, "timeupdate", 0);
    expect(seen).toEqual([]);

    // Within a frame of 6 settles and reports.
    emit(el, "seeked", 6 - 1 / 30);
    expect(seen).toEqual([6 - 1 / 30]);
  });

  it("does not let an older seek's time undo a later seek", async () => {
    const seen: number[] = [];
    let handed: PlayerElement | null = null;
    await act(async () =>
      root.render(
        <HfPlayer
          src="/api/compositions/demo/files/index.html"
          width={320}
          height={180}
          startAt={{ current: 0 }}
          onTime={(t) => seen.push(t)}
          onPlayer={(p) => (handed = p)}
        />,
      ),
    );
    const el = host.querySelector("hyperframes-player") as FakePlayer;
    emit(el, "ready");

    handed!.seek(6);
    handed!.seek(10);
    emit(el, "timeupdate", 0);
    emit(el, "timeupdate", 6);
    expect(seen).toEqual([]);

    emit(el, "seeked", 10);
    expect(seen).toEqual([10]);
  });

  it("releases after a timeout if the player never reports the sought moment", async () => {
    const seen: number[] = [];
    let handed: PlayerElement | null = null;
    await act(async () =>
      root.render(
        <HfPlayer
          src="/api/compositions/demo/files/index.html"
          width={320}
          height={180}
          startAt={{ current: 0 }}
          onTime={(t) => seen.push(t)}
          onPlayer={(p) => (handed = p)}
        />,
      ),
    );
    const el = host.querySelector("hyperframes-player") as FakePlayer;
    emit(el, "ready");

    handed!.seek(20);
    emit(el, "seeked", 15);
    expect(seen).toEqual([]);

    // Way out: after the fallback wait, the playhead can still move.
    vi.advanceTimersByTime(1000);
    emit(el, "timeupdate", 15);
    expect(seen).toEqual([15]);
  });

  it("takes a replacement player where the playhead went while it was about to show", async () => {
    const seen: number[] = [];
    const startAt = { current: 0 };
    const draw = (v: number) =>
      act(async () => root.render(<HfPlayer src={`/api/compositions/demo/files/index.html?v=${v}`} width={320} height={180} startAt={startAt} onTime={(t) => seen.push(t)} />));
    await draw(1);
    emit(host.querySelector("hyperframes-player") as FakePlayer, "ready");
    await draw(2);
    const second = host.querySelectorAll("hyperframes-player")[1] as FakePlayer;
    emit(second, "ready");
    emit(second, "painted");
    // A click on the ruler in the moment before the swap: only the old player is told.
    startAt.current = 2;
    vi.advanceTimersByTime(80);
    expect(second.seeks).toEqual([2]);
    // It gets its own moment to paint that, then shows.
    expect(second.style.zIndex).toBe("0");
    vi.advanceTimersByTime(80);
    expect(second.style.zIndex).toBe("1");
    emit(second, "timeupdate", 0);
    expect(seen).not.toContain(0);
    emit(second, "seeked", 2);
    expect(seen.at(-1)).toBe(2);
  });

  it("holds out stale 0 from a replacement player swapped in by show", async () => {
    const seen: number[] = [];
    const startAt = { current: 6 };
    await act(async () =>
      root.render(
        <HfPlayer
          src="/api/compositions/demo/files/index.html?v=1"
          width={320}
          height={180}
          startAt={startAt}
          onTime={(t) => seen.push(t)}
        />,
      ),
    );
    const first = host.querySelector("hyperframes-player") as FakePlayer;
    emit(first, "ready");
    emit(first, "seeked", 6);
    expect(seen).toEqual([6]);

    // Reload with a new src: a second player loads beneath the first.
    await act(async () =>
      root.render(
        <HfPlayer
          src="/api/compositions/demo/files/index.html?v=2"
          width={320}
          height={180}
          startAt={startAt}
          onTime={(t) => seen.push(t)}
        />,
      ),
    );
    const players = host.querySelectorAll("hyperframes-player");
    expect(players.length).toBe(2);
    const second = players[1] as FakePlayer;

    emit(second, "ready");
    emit(second, "painted");
    // Swap completes after SEEK_PAINT (80 ms), while the seek to 6 is still in flight.
    vi.advanceTimersByTime(80);

    emit(second, "timeupdate", 0);
    expect(seen).toEqual([6]);

    emit(second, "timeupdate", 6);
    expect(seen).toEqual([6, 6]);
  });
});
