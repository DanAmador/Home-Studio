// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CompositionDetail } from "@homestudio/contract/api";
import { liveValue } from "@/lib/live-value";
import { StudioProvider, type Studio } from "./studio-context";
import { TranscriptPanel } from "./transcript-panel";
import { WordEditorProvider, useWordEditorState } from "./word-editor";
import type { VoiceWord } from "./words";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const WORDS: VoiceWord[] = ["one", "two", "three", "four", "five", "six"].map((text, i) => ({
  word: `voice-1:w${i}`,
  id: `w${i}`,
  clip: "voice-1",
  file: "clip.mp4",
  text,
  start: i * 0.5,
  end: i * 0.5 + 0.4,
  fileStart: i * 0.5,
  fileEnd: i * 0.5 + 0.4,
}));

const DETAIL = {
  name: "test-comp",
  title: "Test comp",
  shotsInOrder: [],
  audio: {
    tracks: [{ n: 1, voice: true }],
    clips: [{ id: "voice-1", file: "clip.mp4", track: 1, start: 0, duration: 4, mediaStart: 0 }],
    files: [{ file: "clip.mp4", duration: 4, transcript: { state: "done" } }],
  },
  captions: null,
} as unknown as CompositionDetail;

function Harness() {
  const ed = useWordEditorState(DETAIL, WORDS, async () => DETAIL, vi.fn(), vi.fn(), 30);
  return (
    <WordEditorProvider value={ed}>
      <TranscriptPanel detail={DETAIL} />
    </WordEditorProvider>
  );
}

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  HTMLElement.prototype.scrollTo = vi.fn();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe("TranscriptPanel", () => {
  it("picks word 1 then shift-picks word 5 without crashing, showing 5 words with Cut enabled", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
    client.setQueryData(["library"], { folders: [] });
    const studio: Studio = {
      name: DETAIL.name,
      detail: DETAIL,
      edit: async () => DETAIL,
      run: async () => DETAIL,
      busy: false,
      fps: 30,
      playhead: liveValue(0),
      seek: vi.fn(),
      say: vi.fn(),
      refuse: vi.fn(),
      locked: null,
    };

    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <StudioProvider value={studio}>
            <Harness />
          </StudioProvider>
        </QueryClientProvider>,
      );
    });

    const word1 = host.querySelector<HTMLElement>('[data-word="voice-1:w0"]');
    const word5 = host.querySelector<HTMLElement>('[data-word="voice-1:w4"]');
    expect(word1).not.toBeNull();
    expect(word5).not.toBeNull();

    await act(async () => {
      word1!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }));
    });
    await act(async () => {
      word5!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, shiftKey: true }));
    });

    const picked = host.querySelectorAll('[data-picked="true"]');
    expect(picked).toHaveLength(5);

    const footer = host.querySelector("footer");
    expect(footer).not.toBeNull();
    expect(footer!.textContent).toContain("“one two three four five”");

    const cutBtn = [...footer!.querySelectorAll("button")].find((b) => b.textContent?.includes("Cut"));
    expect(cutBtn).toBeDefined();
    expect(cutBtn!.disabled).toBe(false);

    const correctBtn = [...footer!.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Correct");
    expect(correctBtn).toBeDefined();
    expect(correctBtn!.disabled).toBe(true);
  });
});
