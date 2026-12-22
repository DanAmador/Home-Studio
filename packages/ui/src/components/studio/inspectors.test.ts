import { describe, expect, it, vi } from "vitest";

// The tests run without a DOM: the player's custom element, which only the drawn panels need, isn't defined here.
vi.mock("@hyperframes/player", () => ({}));
import type { CompositionDetail } from "@homestudio/contract/api";
import { placedLeaves, sceneOf } from "@homestudio/contract/scenes";
import { inspectorFor, type InspectorContext, registeredInspectors, registerInspector, unregisterInspector } from "./studio-inspector";
import { registeredProjectGroups, type ProjectSheetContext } from "./project-sheet";
import { itemOf, type Pick, readPick, slotOf, writePick } from "./selection";
// Two compositions as the engine serves them (`GET /api/compositions/:name`), recorded and cut down to what a pick reads:
// "intro" has scenes, cues, an audio clip and track; "camera-demo-example" has camera keys.
import recorded from "./fixtures/picks.details.json";

const details = recorded as unknown as Record<string, CompositionDetail>;

/** What the studio resolves a pick to, as composition-studio.tsx does, from the address's `?sel=`. */
function contextOf(detail: CompositionDetail, sel: string | null, over: Partial<InspectorContext> = {}): InspectorContext {
  const pick: Pick = readPick(sel);
  const picked = sceneOf(detail.shotsInOrder, slotOf(pick) ?? "");
  const leaves = placedLeaves(detail.shotsInOrder);
  return {
    pickedAudio: pick?.kind === "audio" ? detail.audio.clips.find((c) => c.id === pick.id) : undefined,
    pickedTrack: pick?.kind === "track" ? detail.audio.tracks.find((t) => t.n === pick.n) : undefined,
    cameraPick: itemOf(pick, "camera") === null ? null : Number(itemOf(pick, "camera")),
    pickedCue: pick?.kind === "cue" ? picked?.elements.find((e) => e.id === pick.id) : undefined,
    picked,
    commentInspector: null,
    laneInspector: null,
    detail,
    leaves,
    elements: leaves.flatMap((s) => s.elements),
    ...over,
  } as InspectorContext;
}

/** The right column's chain of ifs before it was a list: which inspector each pick drew. */
function before(c: InspectorContext): string | null {
  if (c.laneInspector) return "lane";
  else if (c.commentInspector) return "comment";
  else if (c.pickedAudio) return "audio";
  else if (c.pickedTrack) return "track";
  else if (c.cameraPick !== null && !c.detail.source) return "camera";
  else if (c.pickedCue && c.picked) return "cue";
  else if (c.picked) return "scene";
  return null;
}

/** Every pick the address can hold on `detail`, written as the studio writes it, and one that names nothing. */
function everyPick(detail: CompositionDetail): (string | null)[] {
  const leaves = placedLeaves(detail.shotsInOrder);
  const picks: Pick[] = [
    null,
    ...leaves.map((s) => ({ kind: "scene" as const, slot: s.slot })),
    ...leaves.flatMap((s) => s.elements.map((e) => ({ kind: "cue" as const, slot: s.slot, id: e.id }))),
    ...detail.audio.clips.map((c) => ({ kind: "audio" as const, id: c.id })),
    ...detail.audio.tracks.map((t) => ({ kind: "track" as const, n: t.n })),
    ...leaves.flatMap((s) => s.camera).map((_, i) => ({ kind: "item" as const, lane: "camera", id: String(i) })),
    { kind: "scene", slot: "no-such-scene" },
  ];
  return picks.map(writePick);
}

describe("the right column's inspectors, a list keyed by the kind of pick", () => {
  it("are asked in the order the chain of ifs asked them", () => {
    expect(registeredInspectors().map((d) => d.kind)).toEqual(["lane", "comment", "audio", "track", "camera", "cue", "scene"]);
  });

  for (const [name, detail] of Object.entries(details)) {
    it(`give every pick of the recorded "${name}" the inspector it had before`, () => {
      const sels = everyPick(detail);
      expect(sels.length).toBeGreaterThan(3);
      for (const sel of sels) {
        for (const over of [{}, { commentInspector: "c" }, { laneInspector: "l" }, { commentInspector: "c", laneInspector: "l" }]) {
          const ctx = contextOf(detail, sel, over);
          expect(inspectorFor(ctx)?.kind ?? null, `${sel} ${JSON.stringify(over)}`).toBe(before(ctx));
        }
      }
    });
  }

  it("draw no camera key on a source, which has no camera, as before", () => {
    const detail = { ...details["camera-demo-example"]!, source: { producer: "x" } } as unknown as CompositionDetail;
    const ctx = contextOf(detail, writePick({ kind: "item", lane: "camera", id: "0" }));
    expect(inspectorFor(ctx)?.kind ?? null).toBe(before(ctx));
  });

  it("take a plug-in's kind of pick, asked after the ones there, and let it go again", () => {
    const Inspector = () => null;
    registerInspector({ kind: "plugin-lane", shows: (c) => c.cameraPick === 99, Inspector });
    try {
      const ctx = contextOf(details["intro"]!, writePick({ kind: "item", lane: "camera", id: "99" }), { detail: { ...details["intro"]!, source: { producer: "x" } } as unknown as CompositionDetail });
      expect(inspectorFor(ctx)?.kind).toBe("plugin-lane");
      expect(registeredInspectors().at(-1)?.kind).toBe("plugin-lane");
    } finally {
      unregisterInspector("plugin-lane");
    }
    expect(registeredInspectors().map((d) => d.kind)).not.toContain("plugin-lane");
  });
});

describe("the project sheet's groups, a list", () => {
  const sheetOf = (detail: CompositionDetail) => ({ detail }) as unknown as ProjectSheetContext;
  it("are drawn in the order they were written, Formats and the same-twice check last", () => {
    expect(registeredProjectGroups().map((g) => [g.id, g.title ?? null])).toEqual([
      ["about", "About"],
      ["delivery", "Delivery"],
      ["footage", "Footage"],
      ["formulas", "Formulas"],
      ["formats", "Formats"],
      ["same-twice", null],
    ]);
  });
  it("show Footage and the same-twice check only when the composition has them, as before", () => {
    const shown = (detail: CompositionDetail) => registeredProjectGroups().filter((g) => !g.shows || g.shows(sheetOf(detail))).map((g) => g.id);
    const bare = { ...details["intro"]!, footage: [] } as unknown as CompositionDetail;
    expect(shown(bare)).toEqual(["about", "delivery", "formulas", "formats"]);
    const filmed = { ...bare, footage: [{ case: { experiment: "e", case: "c" }, media: "clip" }] } as unknown as CompositionDetail;
    expect(shown(filmed)).toEqual(["about", "delivery", "footage", "formulas", "formats", "same-twice"]);
  });
});
