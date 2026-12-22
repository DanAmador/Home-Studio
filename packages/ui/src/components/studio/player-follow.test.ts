import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import type { CompositionDetail, PlayerDocument } from "@homestudio/contract/api";
import { compositionsPlaying } from "@/hooks/useEngineEvents";
import { patchTimes, timingChanges } from "./project-panels";

// The player's custom element needs a page; these read none of it.
vi.mock("@hyperframes/player", () => ({}));

/** What the player follows after an edit: the times alone that moved, patched in place; anything else loaded again. */

const doc = (times: PlayerDocument["times"], shape = "s1", version = "v1"): PlayerDocument => ({ version, shape, times });

describe("timingChanges", () => {
  const before = doc([
    { scope: "", id: "a", attrs: { "data-start": "0", "data-duration": "2" } },
    { scope: "a", id: "cue", attrs: { "data-start": "1", "data-duration": "0.5" } },
  ]);

  it("says each timed element whose times moved, with them as they are now, and null for an attribute gone", () => {
    const after = doc(
      [
        { scope: "", id: "a", attrs: { "data-start": "0", "data-duration": "2" } },
        { scope: "a", id: "cue", attrs: { "data-start": "1.25" } },
      ],
      "s1",
      "v2",
    );
    expect(timingChanges(before, after)).toEqual([{ scope: "a", id: "cue", attrs: { "data-start": "1.25", "data-duration": null } }]);
  });

  it("is nothing for the same times, and null for another shape or another set of elements", () => {
    expect(timingChanges(before, doc(before.times, "s1", "v2"))).toEqual([]);
    expect(timingChanges(before, doc(before.times, "s2", "v2"))).toBeNull();
    expect(timingChanges(before, doc(before.times.slice(0, 1), "s1", "v2"))).toBeNull();
    expect(timingChanges(before, doc([before.times[0]!, { scope: "a", id: "other", attrs: {} }], "s1", "v2"))).toBeNull();
  });
});

describe("patchTimes", () => {
  it("leaves a player it can't reach, or one whose runtime can't bind its timelines again, to be loaded again", () => {
    const changes = [{ scope: "", id: "a", attrs: { "data-start": "1" } }];
    expect(patchTimes(null, changes, 0)).toBe(false);
    const empty = { contentWindow: {}, contentDocument: {} } as unknown as HTMLIFrameElement;
    expect(patchTimes(empty, changes, 0)).toBe(false);
    const hostile = {
      get contentWindow(): Window {
        throw new Error("cross-origin");
      },
    } as unknown as HTMLIFrameElement;
    expect(patchTimes(hostile, changes, 0)).toBe(false);
  });
});

describe("compositionsPlaying", () => {
  it("names the compositions read that play a landed shot, as a scene's shot or a scene's footage", () => {
    const client = new QueryClient();
    const detail = (name: string, shots: string[], footage: string[] = []) =>
      ({ name, shotsInOrder: shots.map((shot) => ({ producer: "p", shot })), footage: footage.map((shot) => ({ producer: "p", shot })) }) as unknown as CompositionDetail;
    client.setQueryData(["composition", "a"], detail("a", ["one"]));
    client.setQueryData(["composition", "b"], detail("b", ["two"], ["three"]));
    client.setQueryData(["composition", "c"], detail("c", ["four"]));
    client.setQueryData(["composition", "a", "script", "head"], { moments: [] });
    expect(compositionsPlaying(client, "p", ["one", "three"]).sort()).toEqual(["a", "b"]);
    expect(compositionsPlaying(client, "q", ["one"])).toEqual([]);
  });
});
