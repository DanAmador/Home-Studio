import { describe, expect, it } from "vitest";
import type { CatalogEntry, ParameterSpec, ValueTypeSpec } from "@homestudio/contract";
import { actionsOf, fieldsFor, otherClips, parseLabel, scheduleFromLabels, scheduleSpecs, subjectsFor, whoEntries, whoOf, withActionAt } from "./schedule";

const choice = (...ids: string[]) => ({ kind: "choice" as const, options: ids.map((id) => ({ id })) });

// a game's jump-lineup, as its describe declares it.
const jumpLineupAction: ValueTypeSpec = {
  name: "jumpLineupAction",
  fields: [
    { name: "t", type: { kind: "number", min: 0, unit: "s" }, required: true, role: "moment" },
    { name: "who", type: choice("chunky", "bare", "tall", "swole", "all"), required: true },
    { name: "do", type: choice("grow", "jump"), required: true },
    { name: "hold", type: { kind: "number", unit: "s" } },
  ],
};
// A web recipe's: its subject is open text.
const pageAction: ValueTypeSpec = {
  name: "pageAction",
  fields: [
    { name: "t", type: { kind: "number", min: 0, unit: "s" }, required: true },
    { name: "who", type: { kind: "text" }, required: true },
    { name: "do", type: choice("hold", "point", "click", "scroll", "scroll-up"), required: true },
  ],
};
const specs: ParameterSpec[] = [
  { name: "seconds", type: { kind: "number" } },
  { name: "schedule", type: { kind: "values", name: "jumpLineupAction" } },
  { name: "loadout", type: { kind: "values", name: "weapon" } },
];

describe("scheduleSpecs", () => {
  it("finds a list of a value type with t, who and do, and what it allows", () => {
    const [s, ...more] = scheduleSpecs(specs, [jumpLineupAction, { name: "weapon", fields: [{ name: "item", type: { kind: "text" } }] }]);
    expect(more).toEqual([]);
    expect(s!.spec.name).toBe("schedule");
    expect(s!.verbs).toEqual(["grow", "jump"]);
    expect(s!.subjects).toEqual(["chunky", "bare", "tall", "swole", "all"]);
  });

  it("leaves who open when the producer declares it as text", () => {
    const [s] = scheduleSpecs([{ name: "schedule", type: { kind: "values", name: "pageAction" } }], [pageAction]);
    expect(s!.subjects).toBeNull();
  });
});

describe("parseLabel", () => {
  it("reads do:who", () => expect(parseLabel("jump:swole")).toEqual({ do: "jump", who: "swole" }));
  it("reads a hold after a slash", () => expect(parseLabel("jump:swole/0.8")).toEqual({ do: "jump", who: "swole", hold: 0.8 }));
  it("drops the #n that keeps names apart", () => expect(parseLabel("jump:all#2")).toEqual({ do: "jump", who: "all" }));
  it("reads a hold and a #n together", () => expect(parseLabel("jump:all/1.2#3")).toEqual({ do: "jump", who: "all", hold: 1.2 }));
  it("keeps a web subject's own : / and #", () => {
    expect(parseLabel("hold:#details/0.8")).toEqual({ do: "hold", who: "#details", hold: 0.8 });
    expect(parseLabel("point:a:hover")).toEqual({ do: "point", who: "a:hover" });
    expect(parseLabel("click:Details / Downloads")).toEqual({ do: "click", who: "Details / Downloads" });
    expect(parseLabel('click:[aria-label="Details"]#2')).toEqual({ do: "click", who: '[aria-label="Details"]' });
  });
  it("keeps a hyphenated verb whole", () => expect(parseLabel("scroll-up:main")).toEqual({ do: "scroll-up", who: "main" }));
  it("refuses a label that only names a moment", () => {
    expect(parseLabel("beat")).toBeNull();
    expect(parseLabel(":swole")).toBeNull();
    expect(parseLabel("jump:")).toBeNull();
  });
});

describe("scheduleFromLabels", () => {
  const [jump] = scheduleSpecs(specs, [jumpLineupAction]);
  const scene = { offset: 0.5, seconds: 4, fps: 30 };

  it("puts each label at its scene second plus where the scene starts in its clip, in order", () => {
    const { actions } = scheduleFromLabels([{ name: "jump:all#2", at: 3 }, { name: "grow:all", at: 0.1 }, { name: "jump:swole", at: 1.7 }], jump!, scene);
    expect(actions).toEqual([
      { t: 0.6, who: "all", do: "grow" },
      { t: 2.2, who: "swole", do: "jump" },
      { t: 3.5, who: "all", do: "jump" },
    ]);
  });

  it("snaps a label between frames onto a frame", () => {
    const { actions } = scheduleFromLabels([{ name: "jump:all", at: 1.01 }], jump!, { offset: 0, seconds: 4, fps: 30 });
    expect(actions[0]!.t * 30).toBeCloseTo(Math.round(actions[0]!.t * 30), 6);
  });

  it("leaves, with why, a label that names nothing, is past the scene, or names what the recipe doesn't take", () => {
    const { actions, read } = scheduleFromLabels(
      [
        { name: "intro", at: 0 },
        { name: "jump:all", at: 9 },
        { name: "fly:all", at: 1 },
        { name: "jump:bob", at: 1 },
        { name: "jump:tall", at: 2 },
      ],
      jump!,
      scene,
    );
    expect(actions.map((a) => a.who)).toEqual(["tall"]);
    expect(read.filter((r) => !r.ok).map((r) => r.name)).toEqual(["intro", "jump:all", "fly:all", "jump:bob"]);
  });

  it("takes any subject when who is open", () => {
    const [page] = scheduleSpecs([{ name: "schedule", type: { kind: "values", name: "pageAction" } }], [pageAction]);
    const { actions } = scheduleFromLabels([{ name: "click:#details", at: 1 }], page!, scene);
    expect(actions).toEqual([{ t: 1.5, who: "#details", do: "click" }]);
  });

  it("keeps what each action carries, which a label's name can't: the nth do:who takes the payload of the schedule's nth action of that do and who", () => {
    // A web action converted from a performance: its verbs carry text and a path.
    const webAction: ValueTypeSpec = {
      name: "webAction",
      fields: [...pageAction.fields.filter((f) => f.name !== "do"), { name: "do", type: choice("click", "drag", "type"), required: true }, { name: "text", type: { kind: "text" } }],
    };
    const [page] = scheduleSpecs([{ name: "clip-1", type: { kind: "values", name: "webAction" } }], [webAction]);
    const before = [
      { t: 0.5, who: "field:note", do: "type", text: "hi", hold: 0.133 },
      { t: 1, who: "field:note", do: "type", text: "there", hold: 0.333 },
      { t: 2, who: "here:0.7,0.7", do: "drag", path: [{ x: 1, y: 2 }, { x: 3, y: 4 }], hold: 1.2 },
    ];
    const labels = [
      { name: "drag:here:0.7,0.7/1.2", at: 0.2 },
      { name: "type:field:note", at: 1 },
      { name: "type:field:note#2", at: 2 },
      { name: "type:field:note#3", at: 3 },
    ];
    const { actions } = scheduleFromLabels(labels, page!, { offset: 0, seconds: 4, fps: 30 }, before);
    expect(actions).toEqual([
      { t: 0.2, who: "here:0.7,0.7", do: "drag", path: [{ x: 1, y: 2 }, { x: 3, y: 4 }], hold: 1.2 },
      // The hold comes from its label, or none: only what it carries is kept.
      { t: 1, who: "field:note", do: "type", text: "hi" },
      { t: 2, who: "field:note", do: "type", text: "there" },
      { t: 3, who: "field:note", do: "type" },
    ]);
  });
});

describe("withActionAt", () => {
  it("moves one action and keeps the schedule in order of start", () => {
    const moved = withActionAt(actionsOf([{ t: 1, who: "a", do: "jump" }, { t: 2, who: "b", do: "jump" }]), 0, 2.5);
    expect(moved.map((a) => [a.who, a.t])).toEqual([["b", 2], ["a", 2.5]]);
  });

  it("never moves one before the clip starts", () => expect(withActionAt([{ t: 1, who: "a", do: "jump" }], 0, -3)[0]!.t).toBe(0));
});

describe("actionsOf", () => {
  it("reads what isn't a list of actions as none", () => {
    expect(actionsOf(undefined)).toEqual([]);
    expect(actionsOf("jump:all@2")).toEqual([]);
    expect(actionsOf([{ t: 1, who: "a" }])).toEqual([]);
  });
});

describe("otherClips", () => {
  const specs: ParameterSpec[] = [
    { name: "pick-and-play", type: { kind: "values", name: "jumpLineupAction" } },
    { name: "again", type: { kind: "values", name: "jumpLineupAction" } },
    { name: "clip", type: choice("pick-and-play", "again") },
  ];
  it("names the schedules of a take's other clips for a page of one clip, and none for the whole take", () => {
    expect([...otherClips(specs, [jumpLineupAction], { clip: "again" })]).toEqual(["pick-and-play"]);
    expect([...otherClips(specs, [jumpLineupAction], {})]).toEqual([]);
    // A clip no schedule is named after leaves them all.
    expect([...otherClips(specs, [jumpLineupAction], { clip: "intro" })]).toEqual([]);
  });
});

describe("a provider's verbs, from the producer's catalog", () => {
  // A web producer with a provider: its webAction's do lists the house verbs and the provider's, and
  // the catalog says which kind each verb's who names and which fields are its own.
  const entry = (kind: string, id: string, title: string, facts: Record<string, unknown> = {}): CatalogEntry => ({ kind, id, title, text: null, tags: [], facts, picture: null });
  const email: ParameterSpec = { name: "email", title: "Email", type: { kind: "text" } };
  const webAction: ValueTypeSpec = {
    name: "webAction",
    fields: [
      { name: "t", type: { kind: "number", min: 0, unit: "s" }, required: true, role: "moment" },
      { name: "who", type: { kind: "text" }, required: true },
      { name: "do", type: choice("click", "type", "select-part", "request-review", "open-place"), required: true },
      { name: "hold", type: { kind: "number", unit: "s" } },
      { name: "text", type: { kind: "text" } },
      { name: "path", type: { kind: "values", name: "point" } },
      email,
    ],
  };
  const entries: CatalogEntry[] = [
    entry("place", "product", "Product details", { route: "/explorer/product/:productId/:tab?" }),
    entry("verb", "select-part", "Select", { who: "part", fields: [] }),
    entry("verb", "request-review", "Request a review", { fields: [email] }),
    // Its who names a kind the catalog has nothing of yet.
    entry("verb", "open-place", "Open", { who: "screen", fields: [] }),
    entry("part", "Battery", "Battery"),
    entry("part", "part:Lid", "Lid"),
  ];
  const specs: ParameterSpec[] = [{ name: "schedule", type: { kind: "values", name: "webAction" } }];
  const [s] = scheduleSpecs(specs, [webAction], entries);

  it("gives a verb whose who names a kind that kind's entries, as kind:id, and leaves the rest open", () => {
    expect(s!.subjects).toBeNull();
    expect(s!.verbSubjects).toEqual({
      "select-part": [
        { who: "part:Battery", title: "Battery" },
        { who: "part:Lid", title: "Lid" },
      ],
      "request-review": null,
      "open-place": null,
    });
    expect(subjectsFor(s!, "select-part")).toEqual(["part:Battery", "part:Lid"]);
    expect(subjectsFor(s!, "request-review")).toBeNull();
    expect(subjectsFor(s!, "click")).toBeNull();
    expect(whoEntries("select-part", entries)!.map(whoOf)).toEqual(["part:Battery", "part:Lid"]);
    expect(whoEntries("click", entries)).toBeNull();
  });

  it("is as before without a catalog", () => {
    const [plain] = scheduleSpecs(specs, [webAction]);
    expect(plain!.verbSubjects).toBeUndefined();
    expect(subjectsFor(plain!, "select-part")).toBeNull();
  });

  it("shows an action of a provider's verb only its own fields, and any other action every field", () => {
    const names = (verb: unknown) => fieldsFor(webAction, verb, entries).map((f) => f.name);
    expect(names("select-part")).toEqual(["t", "who", "do", "hold"]);
    expect(names("request-review")).toEqual(["t", "who", "do", "hold", "email"]);
    expect(names("type")).toEqual(webAction.fields.map((f) => f.name));
    expect(names(undefined)).toEqual(webAction.fields.map((f) => f.name));
  });

  it("reads a label of a hyphenated verb on a kind:id who, with its hold and #n, and refuses a part the catalog doesn't have", () => {
    expect(parseLabel("select-part:part:Battery/0.8#2")).toEqual({ do: "select-part", who: "part:Battery", hold: 0.8 });
    const before = [{ t: 0.5, who: "page", do: "request-review", email: "lea@example.com" }];
    const { actions, read } = scheduleFromLabels(
      [
        { name: "select-part:part:Battery", at: 1 },
        { name: "request-review:page", at: 2 },
        { name: "select-part:part:Lid#2", at: 3 },
        { name: "select-part:part:Hull", at: 3.5 },
      ],
      s!,
      { offset: 0, seconds: 4, fps: 30 },
      before,
    );
    expect(actions).toEqual([
      { t: 1, who: "part:Battery", do: "select-part" },
      { t: 2, who: "page", do: "request-review", email: "lea@example.com" },
      { t: 3, who: "part:Lid", do: "select-part" },
    ]);
    expect(read.filter((r) => !r.ok)).toEqual([{ ok: false, name: "select-part:part:Hull", why: "part:Hull isn't one of part:Battery, part:Lid" }]);
  });
});
