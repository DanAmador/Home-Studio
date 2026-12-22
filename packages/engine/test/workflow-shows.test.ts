import { describe, expect, it } from "vitest";
import type { NodesAnswer } from "@homestudio/contract/api";
import { nodeRegistry } from "../src/workflows/nodes";
import { BUILTINS } from "../src/workflows/nodes/builtins";

/** What GET /api/nodes serves a run's screens: each built-in that makes words, who said, shots, a camera, cuts, a render or a review says so (587). */
describe("a step says what it shows as", () => {
  const listed = (): NodesAnswer["nodes"] => JSON.parse(JSON.stringify(nodeRegistry(BUILTINS.flatMap((n) => (n.tool ? [{ name: n.tool }] : [])), { entries: () => [] }).list().map(({ args: _a, outputs: _o, run: _r, reads: _rd, refuses: _rf, uncached: _u, ...n }) => n)));
  const shows = (id: string) => listed().find((n) => n.id === id)?.shows;

  it("is on the nodes the screens used to find by name, and goes out through the listing", () => {
    expect(shows("words")).toBe("words");
    expect(shows("who-said")).toBe("who");
    expect(shows("name-speakers")).toBe("who");
    expect(shows("plan-shots")).toBe("shots");
    expect(shows("follow-speakers")).toBe("camera");
    expect(shows("mark-cuts")).toBe("cuts");
    expect(shows("cut-bits")).toBe("cuts");
    expect(shows("render")).toBe("render");
    expect(shows("review-sync")).toBe("sync-review");
    expect(shows("prep")).toBe("tracks");
  });

  it("keeps the old name of a step finding the step that shows (words was first-word-times)", () => {
    expect(listed().find((n) => n.was?.includes("first-word-times"))?.shows).toBe("words");
  });
});
