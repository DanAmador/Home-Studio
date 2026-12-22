import { describe, expect, it } from "vitest";
import type { BriefLabel } from "../src/tracks/tools";
import type { CallTool } from "../src/workflows/nodes";
import { namingEdits, peopleByPlace, run, sameName } from "../src/workflows/nodes/name-speakers";

/**
 * Name speakers (two-new-shows 425): the voices named from the words by the cast, linked to the people by where each stands, left to
 * right, written as the owner's names and links on the tracks.
 */

const label = (id: string, more: Partial<BriefLabel> = {}): BriefLabel => ({ id, name: null, link: null, ...more });
/** Three standing in a row (P1 left, P2 middle, P3 right) and a stray right-hand fragment. */
const PEOPLE = [label("P1", { seconds: 1800, x: 0.37 }), label("P2", { seconds: 1790, x: 0.59 }), label("P3", { seconds: 1530, x: 0.88 }), label("P4", { seconds: 39, x: 0.6 })];
const SPEAKERS = ["S1", "S2", "S3", "S4", "S5"].map((id) => label(id));
const PLACES = new Map([
  ["Kira", "P1"],
  ["Omar Calder", "P2"],
  ["Nathan", "P3"],
]);

describe("who stands where", () => {
  it("takes the people on stage longest, as many as are named, left to right", () => {
    expect(peopleByPlace(PEOPLE, ["Kira", "Omar Calder", "Nathan"])).toEqual(PLACES);
    // Fewer people than places: none can be told apart.
    expect(peopleByPlace(PEOPLE.slice(0, 1), ["Kira", "Nathan"])).toEqual(new Map());
  });

  it("reads a first name as the full one", () => {
    expect([sameName("Omar", "Omar Calder"), sameName("omar calder", "Omar Calder"), sameName("Kira", "Nathan"), sameName("Ma", "Kira")]).toEqual([true, true, false, false]);
  });
});

describe("the names and links it writes", () => {
  const named = [
    { id: "S1", name: "Omar", confidence: 0.95, why: "asks" },
    { id: "S2", name: "Nathan", confidence: 0.9, why: "called Nathan before" },
    { id: "S3", name: "Kira", confidence: 0.85, why: "called Kira before" },
    { id: "S4", name: "Kira", confidence: 0.5, why: "mostly Kira" },
    { id: "S5", name: null, confidence: 0.8, why: "the audience" },
  ];

  it("names and links the sure ones, and names each person for their place", () => {
    expect(namingEdits(named, SPEAKERS, PEOPLE, PLACES)).toEqual({
      speakers: { S1: { name: "Omar Calder", link: "P2" }, S2: { name: "Nathan", link: "P3" }, S3: { name: "Kira", link: "P1" } },
      people: { P1: { name: "Kira" }, P2: { name: "Omar Calder" }, P3: { name: "Nathan" } },
    });
    // Several speakers one person: the surest has the name (one label's on a track), the others the link.
    expect(namingEdits(named, SPEAKERS, PEOPLE, PLACES, 0.4).speakers.S4).toEqual({ link: "P1" });
  });

  it("leaves what is named or linked already, and names without linking where no places are given", () => {
    const owned = SPEAKERS.map((s) => (s.id === "S2" ? { ...s, link: "P1" } : s.id === "S5" ? { ...s, name: "Kira" } : s));
    const people = PEOPLE.map((p) => (p.id === "P3" ? { ...p, name: "Matt" } : p));
    const edits = namingEdits(named, owned, people, PLACES);
    expect(edits.speakers).toEqual({ S1: { name: "Omar Calder", link: "P2" }, S3: { link: "P1" } });
    expect(Object.keys(edits.people)).toEqual(["P1", "P2"]);
    expect(namingEdits(named, SPEAKERS, PEOPLE, new Map())).toEqual({ speakers: { S1: { name: "Omar" }, S2: { name: "Nathan" }, S3: { name: "Kira" } }, people: {} });
  });
});

describe("the node's run", () => {
  const tracks = { kind: "tracks" as const, id: "panel/show.mp4" };
  const brief = {
    tracks: [
      { id: "speakers", kind: "segments", made: "speakers: speakers.sherpa 1.0.0", labels: SPEAKERS },
      { id: "regions", kind: "regions", made: "people: people.bytetrack 1.2.0", labels: PEOPLE },
    ],
  };

  it("asks Claude once over the transcript with the cast, and writes the names and links as one track edit", async () => {
    const calls: [string, Record<string, unknown>][] = [];
    const call: CallTool = async (name, args) => {
      calls.push([name, args]);
      if (name === "recording_tracks") return brief;
      if (name === "track_lines") return args.from === 0 ? { lines: ["1 0:01 S1: Kira, what do you think?"], truncated: true, next: 5 } : { lines: ["2 0:05 S3: Mushrooms."] };
      return {};
    };
    const prompts: string[] = [];
    const ask = async (prompt: string) => {
      prompts.push(prompt);
      return { ok: true as const, output: { speakers: [{ id: "S1", name: "Omar Calder", confidence: 0.9, why: "asks" }, { id: "S3", name: "Kira", confidence: 0.9, why: "answers Kira's question" }] } };
    };
    const made = await run({ tracks }, { prompt: "Cast: {cast}\n{lines}", cast: "host: Omar Calder; comedians: Kira, Nathan", places: "Kira, Omar Calder, Nathan" }, { call, ask: ask as never, file: async () => "" });
    expect(prompts).toEqual(["Cast: host: Omar Calder; comedians: Kira, Nathan\n1 0:01 S1: Kira, what do you think?\n2 0:05 S3: Mushrooms."]);
    expect(calls.find(([n]) => n === "edit_tracks")).toEqual([
      "edit_tracks",
      {
        folder: "panel",
        file: "show.mp4",
        labels: { speakers: { S1: { name: "Omar Calder", link: "P2" }, S3: { name: "Kira", link: "P1" } }, regions: { P1: { name: "Kira" }, P2: { name: "Omar Calder" }, P3: { name: "Nathan" } } },
      },
    ]);
    expect((made.tracks as unknown as { data: { speakers: { id: string; person?: string }[] } }[])[0]!.data.speakers.map((s) => [s.id, s.person])).toEqual([
      ["S1", "P2"],
      ["S3", "P1"],
    ]);
  });

  it("passes the tracks through with no cast, and calls nothing", async () => {
    const call: CallTool = async () => {
      throw new Error("no call");
    };
    expect(await run({ tracks }, { prompt: "{cast}", cast: "" }, { call, ask: null, file: async () => "" })).toEqual({ tracks: [tracks] });
  });
});
