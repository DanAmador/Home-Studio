import { describe, expect, it } from "vitest";
import type { CatalogEntry, ParameterSpec, ValueTypeSpec } from "@homestudio/contract";
import type { Lane } from "../recipe-editor/layout";
import { copyPhrase, momentsOf, paletteOf, pastePhrase, removeMoments, shiftMoments, targetOf } from "./moments";

const choice = (...ids: string[]) => ({ kind: "choice" as const, options: ids.map((id) => ({ id })) });
const jumpLineupAction: ValueTypeSpec = {
  name: "jumpLineupAction",
  fields: [
    { name: "t", type: { kind: "number", min: 0, unit: "s" }, required: true },
    { name: "who", type: choice("tall", "swole", "all"), required: true },
    { name: "do", type: choice("grow", "jump"), required: true },
  ],
};
const specs: ParameterSpec[] = [
  { name: "faceOff", type: { kind: "number" } },
  { name: "fatJump", type: { kind: "times" } },
  { name: "schedule", type: { kind: "values", name: "jumpLineupAction" } },
];
const lane = { id: "fat", title: "Fat", color: "#0f0", keys: [specs[1]!], moments: [specs[0]!], length: null } as unknown as Lane;
const layout = { lanes: [lane], lane: () => lane, laneOf: () => "fat" };
const valueTypes = [jumpLineupAction];
const target = targetOf(specs, valueTypes);
const values = {
  faceOff: 5,
  fatJump: [1, 3],
  schedule: [
    { t: 0.5, who: "tall", do: "grow" },
    { t: 2, who: "swole", do: "jump" },
  ],
};
const all = momentsOf(layout, specs, valueTypes, values, [], (s) => s.name);
const byId = (...ids: string[]) => all.filter((m) => ids.includes(m.id));

describe("momentsOf", () => {
  it("lists a lane's keys and lone moments, then each schedule's actions", () => {
    expect(all.map((m) => [m.id, m.kind, m.sec])).toEqual([
      ["fatJump#0", "key", 1],
      ["fatJump#1", "key", 3],
      ["faceOff", "single", 5],
      ["schedule#0", "action", 0.5],
      ["schedule#1", "action", 2],
    ]);
  });
});

describe("shiftMoments", () => {
  it("moves several by the same seconds, snapped to frames, each list back in order", () => {
    const { patch, ids } = shiftMoments(values, byId("fatJump#0", "schedule#0", "faceOff"), 2.51, 30);
    expect(patch.fatJump).toEqual([3, 3.5]);
    expect(patch.faceOff).toBe(7.5);
    expect(patch.schedule).toEqual([
      { t: 2, who: "swole", do: "jump" },
      { t: 3, who: "tall", do: "grow" },
    ]);
    expect(ids.sort()).toEqual(["faceOff", "fatJump#1", "schedule#1"]);
  });

  it("stops at the clip's start", () => {
    expect(shiftMoments(values, byId("fatJump#0"), -4, 30).patch.fatJump).toEqual([0, 3]);
  });
});

describe("copy and paste", () => {
  it("copies keys and actions as a phrase from its first, leaving a lone moment", () => {
    const { phrase, left } = copyPhrase(byId("schedule#1", "fatJump#1", "faceOff"));
    expect(left).toBe(1);
    expect(phrase).toEqual({
      items: [
        { kind: "action", param: "schedule", action: { who: "swole", do: "jump" }, rel: 0 },
        { kind: "key", param: "fatJump", rel: 1 },
      ],
      span: 1,
    });
  });

  it("pastes the phrase at the playhead, so it repeats, and says where they went", () => {
    const { phrase } = copyPhrase(byId("schedule#1", "fatJump#1"));
    const out = pastePhrase(values, phrase!, 4, target, 30);
    expect(out.patch.fatJump).toEqual([1, 3, 5]);
    expect(out.patch.schedule).toEqual([...values.schedule, { t: 4, who: "swole", do: "jump" }]);
    expect(out.ids.sort()).toEqual(["fatJump#2", "schedule#2"]);
    expect(out.left).toEqual([]);
  });

  it("puts a pasted action in order among the rest", () => {
    const { phrase } = copyPhrase(byId("schedule#1"));
    const out = pastePhrase(values, phrase!, 1, target, 30);
    expect((out.patch.schedule as { t: number }[]).map((a) => a.t)).toEqual([0.5, 1, 2]);
    expect(out.ids).toEqual(["schedule#1"]);
  });

  it("leaves what the page doesn't take, with why", () => {
    const out = pastePhrase(values, { items: [{ kind: "action", param: "other", action: { do: "wave", who: "tall" }, rel: 0 }, { kind: "key", param: "hop", rel: 0 }], span: 0 }, 1, target, 30);
    expect(out.pasted).toBe(0);
    expect(out.left).toEqual(["wave · tall (wave isn't one of grow, jump)", "a key of hop (no such row here)"]);
  });

  it("doesn't put a second key on a second that has one", () => {
    expect(pastePhrase(values, { items: [{ kind: "key", param: "fatJump", rel: 0 }], span: 0 }, 3, target, 30).patch.fatJump).toEqual([1, 3]);
  });
});

describe("removeMoments", () => {
  it("takes keys and actions out and keeps a lone moment", () => {
    const { patch, removed } = removeMoments(values, byId("fatJump#0", "schedule#0", "schedule#1", "faceOff"));
    expect(removed).toBe(3);
    expect(patch).toEqual({ fatJump: [3], schedule: [] });
  });
});

describe("paletteOf", () => {
  it("offers a key for each time row and each verb with each subject", () => {
    const items = paletteOf(layout, specs, valueTypes, values, (s) => s.name);
    expect(items.map((i) => `${i.group}/${i.label}`)).toEqual(["Keys/fatJump", "grow/tall", "grow/swole", "grow/all", "jump/tall", "jump/swole", "jump/all"]);
  });
});

describe("a provider's verbs", () => {
  const webAction: ValueTypeSpec = {
    name: "webAction",
    fields: [
      { name: "t", type: { kind: "number", min: 0, unit: "s" }, required: true },
      { name: "who", type: { kind: "text" }, required: true },
      { name: "do", type: choice("click", "select-part", "request-review"), required: true },
    ],
  };
  const entry = (kind: string, id: string, title: string, facts: Record<string, unknown> = {}): CatalogEntry => ({ kind, id, title, text: null, tags: [], facts, picture: null });
  const entries = [entry("verb", "select-part", "Select", { who: "part" }), entry("verb", "request-review", "Request a review"), entry("part", "Battery", "AA Battery"), entry("part", "Lid", "Lid")];
  const webSpecs: ParameterSpec[] = [{ name: "schedule", type: { kind: "values", name: "webAction" } }];
  const webValues = { schedule: [{ t: 1, who: "button:play", do: "click" }] };

  it("offers a verb's catalog subjects by title, page for a verb that names none, and what the schedule names for the house's", () => {
    const items = paletteOf(layout, webSpecs, [webAction], webValues, (s) => s.name, entries);
    expect(items.flatMap((i) => (i.item.kind === "action" ? [`${i.group}/${i.label}/${i.item.action.who}`] : []))).toEqual([
      "click/button:play/button:play",
      "select-part/AA Battery/part:Battery",
      "select-part/Lid/part:Lid",
      "request-review/page/page",
    ]);
  });

  it("pastes a verb's action on a part the catalog has, and leaves one on a part it doesn't, with why", () => {
    const out = pastePhrase(
      webValues,
      {
        items: [
          { kind: "action", param: "schedule", action: { do: "select-part", who: "part:Battery" }, rel: 0 },
          { kind: "action", param: "schedule", action: { do: "select-part", who: "part:Hull" }, rel: 0.5 },
        ],
        span: 0.5,
      },
      2,
      targetOf(webSpecs, [webAction], webValues, entries),
      30,
    );
    expect(out.patch.schedule).toEqual([...webValues.schedule, { t: 2, who: "part:Battery", do: "select-part" }]);
    expect(out.left).toEqual(["select-part · part:Hull (part:Hull isn't one of part:Battery, part:Lid)"]);
  });
});

describe("a take's shot", () => {
  // A take's recipe has a schedule per clip, named after it, and a clip parameter its shots set.
  const takeSpecs: ParameterSpec[] = [
    { name: "pick-and-play", type: { kind: "values", name: "jumpLineupAction" } },
    { name: "again", type: { kind: "values", name: "jumpLineupAction" } },
    { name: "clip", type: choice("pick-and-play", "again") },
  ];
  const takeValues = {
    "pick-and-play": [{ t: 1, who: "tall", do: "jump" }],
    again: [{ t: 0.6, who: "tall", do: "jump" }],
  };

  it("shows, offers and pastes into only its own clip's schedule", () => {
    const one = { ...takeValues, clip: "again" };
    expect(momentsOf(layout, takeSpecs, valueTypes, one, [], (s) => s.name).filter((m) => m.kind === "action").map((m) => m.id)).toEqual(["again#0"]);
    expect(new Set(paletteOf(layout, takeSpecs, valueTypes, one, (s) => s.name).flatMap((p) => (p.item.kind === "action" ? [p.item.param] : [])))).toEqual(new Set(["again"]));
    expect(targetOf(takeSpecs, valueTypes, one).schedules.map((s) => s.spec.name)).toEqual(["again"]);
  });

  it("shows every clip's schedule while the page films the whole take", () => {
    expect(momentsOf(layout, takeSpecs, valueTypes, takeValues, [], (s) => s.name).filter((m) => m.kind === "action").map((m) => m.id)).toEqual(["pick-and-play#0", "again#0"]);
    expect(targetOf(takeSpecs, valueTypes, takeValues).schedules.map((s) => s.spec.name)).toEqual(["pick-and-play", "again"]);
  });
});
