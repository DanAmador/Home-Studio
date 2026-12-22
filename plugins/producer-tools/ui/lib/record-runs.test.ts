import type { RecordRun } from "@homestudio/contract/api";
import { describe, expect, it } from "vitest";
import { recordLine } from "./record-runs";

const session = (patch: Partial<RecordRun> = {}): RecordRun => ({
  id: "r1",
  producer: "acme",
  name: "say-hello",
  about: null,
  state: "recording",
  open: false,
  clips: [],
  moments: [],
  cancelling: false,
  startedAt: "2026-10-07T10:00:00.000Z",
  endedAt: null,
  outcome: null,
  ...patch,
});

describe("recordLine", () => {
  it("says what the person at the recorder's window does next", () => {
    expect(recordLine(session())).toBe("Opening the app in its own window…");
    expect(recordLine(session({ open: true }))).toBe("The app is open in its own window: press Record in its panel to start a clip.");
    expect(recordLine(session({ open: true, clips: [{ name: "clip-1", title: null, recording: true }] }))).toBe("Recording clip 1: Stop ends it.");
    expect(recordLine(session({ open: true, clips: [{ name: "clip-1", title: "Say hello", recording: false }] }))).toBe("1 clip recorded: Record starts another, Done keeps them and writes the recipe.");
    expect(recordLine(session({ open: true, clips: [{ name: "clip-1", title: null, recording: false }, { name: "clip-2", title: null, recording: false }] }))).toBe("2 clips recorded: Record starts another, Done keeps them and writes the recipe.");
    expect(recordLine(session({ cancelling: true }))).toBe("Cancelling: nothing is kept.");
  });

  it("says how it ended", () => {
    expect(recordLine(session({ state: "done", outcome: { state: "done", performance: "videos/say-hello/say-hello.recording.json", recipe: "say-hello", clips: 2 } }))).toBe("Kept 2 clips in videos/say-hello/say-hello.recording.json and wrote the recipe say-hello.");
    expect(recordLine(session({ state: "cancelled", outcome: { state: "cancelled", message: "Cancelled: nothing was kept." } }))).toBe("Cancelled: nothing was kept.");
    expect(recordLine(session({ state: "failed", outcome: { state: "failed", message: "The recorder failed: no window." } }))).toBe("The recorder failed: no window.");
  });
});
