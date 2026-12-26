import { afterEach, describe, expect, it, vi } from "vitest";
import type { FolderPrepAnswer, PrepCapabilityChoice, PrepModuleEntry, Recording, RecordingPrepPlan } from "@homestudio/contract/api";
import type { PrepModuleManifest, PrepRecipe } from "@homestudio/contract/prep";
import { api } from "./api";
import {
  addStep,
  bindingFor,
  bindingOffer,
  choiceFor,
  copyOf,
  freeId,
  labelOf,
  paramErrors,
  paramFields,
  pinned,
  queuedWords,
  recipeErrors,
  recipeOf,
  rerunOn,
  shownSteps,
  shownValue,
  sourceOf,
  staleOffer,
  stringsText,
  withParam,
} from "./prep";

const answer = (status: number, body: unknown) => new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

afterEach(() => {
  vi.unstubAllGlobals();
});

/** A params schema with every kind the form draws, as modules write them. */
const schema: PrepModuleManifest["params"] = {
  type: "object",
  properties: {
    prompt: { type: "string", minLength: 1, default: "one stretch of the recording about one thing, that starts where the talk turns to it and ends where it moves on.", description: "What a section is." },
    label: { type: "string", default: "section" },
    kinds: { type: "array", items: { type: "string" }, default: [] },
    channels: { type: "array", items: { type: "string", enum: ["laughter", "applause", "speech"] } },
    minSeconds: { type: "number", minimum: 0, default: 0 },
    threshold: { type: "number", exclusiveMinimum: 0, maximum: 2, default: 1 },
    count: { type: "integer", minimum: 1 },
    snapToSpanEnd: { type: "boolean", default: false },
    model: { enum: ["small", "large"], default: "small" },
    mapping: { type: "object", additionalProperties: { type: "string" } },
  },
  required: ["label"],
  additionalProperties: false,
};

const manifest = (id: string, params: PrepModuleManifest["params"] = { type: "object", properties: {} }, priority = 50): PrepModuleManifest => ({
  id,
  version: "1.0.0",
  name: id,
  capability: id.split(".")[0]!,
  priority,
  takes: [],
  makes: [],
  params,
  requires: {},
  run: { command: ["node", "run.mjs"] },
});
const entry = (m: PrepModuleManifest, runs: PrepModuleEntry["runs"] = { ok: true }): PrepModuleEntry => ({ id: m.id, dir: `/modules/${m.id}`, builtin: false, manifest: m, error: null, runs });

describe("a module's params as a form", () => {
  const fields = paramFields(schema);
  const field = (key: string) => fields.find((f) => f.key === key)!;

  it("draws each property by its kind, in the schema's order, with a label made from its key", () => {
    expect(fields.map((f) => [f.key, f.kind])).toEqual([
      ["prompt", "string"],
      ["label", "string"],
      ["kinds", "strings"],
      ["channels", "strings"],
      ["minSeconds", "number"],
      ["threshold", "number"],
      ["count", "number"],
      ["snapToSpanEnd", "boolean"],
      ["model", "enum"],
      ["mapping", "other"],
    ]);
    expect(field("prompt")).toMatchObject({ label: "Prompt", long: true, about: "What a section is.", required: false });
    expect(field("label")).toMatchObject({ long: false, default: "section", required: true });
    expect(field("minSeconds")).toMatchObject({ label: "Min seconds", integer: false, min: 0, max: null, default: 0 });
    expect(field("threshold")).toMatchObject({ min: 0, max: 2, default: 1 });
    expect(field("count")).toMatchObject({ integer: true, min: 1, default: null });
    expect(field("channels")).toMatchObject({ options: ["laughter", "applause", "speech"], default: null });
    expect(field("model")).toMatchObject({ options: ["small", "large"], default: "small" });
    expect(labelOf("sample_fps")).toBe("Sample fps");
    expect(paramFields(undefined)).toEqual([]);
    expect(paramFields({ type: "object", properties: {} })).toEqual([]);
  });

  it("keeps only what the owner set: typed text becomes a number or a list, and an empty number goes back to the default", () => {
    let params = withParam(undefined, field("minSeconds"), "12.5");
    expect(params).toEqual({ minSeconds: 12.5 });
    params = withParam(params, field("kinds"), "premise, story ,, crowd work");
    expect(params).toEqual({ minSeconds: 12.5, kinds: ["premise", "story", "crowd work"] });
    expect(stringsText(params.kinds)).toBe("premise, story, crowd work");
    params = withParam(params, field("snapToSpanEnd"), true);
    expect(shownValue(field("snapToSpanEnd"), params)).toBe(true);
    // Shown at the module's default until set.
    expect(shownValue(field("label"), params)).toBe("section");
    params = withParam(params, field("minSeconds"), "");
    expect(params).toEqual({ kinds: ["premise", "story", "crowd work"], snapToSpanEnd: true });
    // Put back: the key goes, and the params it was given are left as they were.
    const before = { model: "large" };
    expect(withParam(before, field("model"), undefined)).toEqual({});
    expect(before).toEqual({ model: "large" });
  });

  it("says what is out of the schema's bounds before a save", () => {
    expect(paramErrors(fields, { label: "bit" })).toEqual([]);
    expect(paramErrors(fields, { label: "bit", minSeconds: -1, count: 1.5, threshold: 3, model: "huge", channels: ["laughter", "gunshot"] })).toEqual([
      "Channels can't hold gunshot: it takes laughter, applause, speech.",
      "Min seconds must be at least 0.",
      "Threshold must be at most 2.",
      "Count must be a whole number.",
      "Model must be one of small, large.",
    ]);
    expect(paramErrors(fields, withParam({ label: "bit" }, fields.find((f) => f.key === "count")!, "two"))).toEqual(["Count must be a number."]);
    expect(paramErrors(paramFields({ type: "object", properties: { label: { type: "string" } }, required: ["label"] }), {})).toEqual(["Label must be set."]);
  });
});

describe("making a prep", () => {
  const sections = manifest("sections.claude", schema);
  const people = [manifest("people-boxes.vision", undefined, 50), manifest("people-boxes.rfdetr", { type: "object", properties: { size: { type: "integer", minimum: 1, default: 640 } } }, 40)];
  const modules = [entry(sections), entry(people[0]!, { ok: false, why: "it needs darwin arm64" }), entry(people[1]!)];
  const choices: PrepCapabilityChoice[] = [
    { capability: "sections", module: "sections.claude", why: "sections.claude: the only one, and it runs here (linux x64)", passedOver: [], outcome: "chosen" },
    { capability: "people-boxes", module: "people-boxes.rfdetr", why: "people-boxes.rfdetr: first that runs here (linux x64)", passedOver: [{ module: "people-boxes.vision", why: "can't run here: it needs darwin arm64" }], outcome: "chosen" },
  ];

  it("from a preset is a copy under an id of the owner's, and a step added by capability gets an id that is free", () => {
    const preset: PrepRecipe = { id: "standup-set", name: "Stand-up set", steps: [{ id: "words", capability: "words" }], queries: [] };
    expect(copyOf(preset, [])).toEqual({ ...preset });
    const copy = copyOf(preset, ["standup-set", "default"]);
    expect(copy).toMatchObject({ id: "standup-set-2", name: "Stand-up set (copy)", steps: [{ id: "words", capability: "words" }] });
    expect(copy.steps).not.toBe(preset.steps);
    expect(freeId("My Sets!", ["my-sets"])).toBe("my-sets-2");
    const two = addStep(addStep(copy, "people-boxes"), "people-boxes");
    expect(two.steps.map((s) => s.id)).toEqual(["words", "people-boxes", "people-boxes-2"]);
  });

  it("shows which module would run each step here and why the others were passed over; a pin names its own", () => {
    expect(choiceFor({ id: "boxes", capability: "people-boxes" }, modules, choices)).toMatchObject({ module: "people-boxes.rfdetr", ok: true, passedOver: [{ module: "people-boxes.vision" }] });
    const vision = pinned({ id: "boxes", capability: "people-boxes" }, "people-boxes.vision");
    expect(vision.use).toBe("people-boxes.vision");
    expect(choiceFor(vision, modules, choices)).toMatchObject({ module: null, ok: false, why: expect.stringContaining("can't run here") });
    expect(pinned(vision, null)).toEqual({ id: "boxes", capability: "people-boxes" });
    expect(choiceFor({ id: "x", capability: "gunshots" }, modules, choices)).toMatchObject({ ok: false, why: 'No installed module computes "gunshots".' });
  });

  it("can't be saved without a name, a step, or with params out of bounds", () => {
    const empty: PrepRecipe = { id: "my-prep", name: "My prep", steps: [] };
    expect(recipeErrors(empty, modules, choices)).toEqual(["Add at least one step."]);
    const bits: PrepRecipe = { ...empty, steps: [{ id: "bits", capability: "sections", params: { label: "bit", minSeconds: -5 } }] };
    expect(recipeErrors(bits, modules, choices)).toEqual(["bits: Min seconds must be at least 0."]);
    expect(recipeErrors({ ...bits, name: " ", steps: [{ id: "bits", capability: "sections", params: { label: "bit" } }] }, modules, choices)).toEqual(["Give it a name."]);
  });
});

describe("saving a prep: stale recordings and Re-run on N", () => {
  it("offers a re-run when the save names recordings, and the re-run preps each folder named", async () => {
    const saved = { prep: { id: "sets", name: "Sets", steps: [{ id: "words", capability: "words" }] }, stale: [{ folder: "sets", recordings: ["sets/a.mp4", "sets/b.mp4"] }, { folder: "club", recordings: ["club/c.mp4"] }] };
    const queued = (n: number): FolderPrepAnswer => ({ queued: Array.from({ length: n }, () => ({}) as FolderPrepAnswer["queued"][number]), current: [] });
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(answer(200, saved))
      .mockResolvedValueOnce(answer(202, queued(2)))
      .mockResolvedValueOnce(answer(200, { queued: [], current: ["club/c.mp4"] }));
    vi.stubGlobal("fetch", fetch);

    const got = await api.savePrep(saved.prep);
    const [url, init] = fetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/preps/sets");
    expect(init.method).toBe("PUT");
    expect(JSON.parse(init.body as string)).toEqual(saved.prep);
    expect(staleOffer(got)).toEqual({ count: 3, folders: ["sets", "club"], label: "Re-run on 3" });

    const ran = await rerunOn(got.stale, api.prepFolder);
    expect(fetch.mock.calls.slice(1).map(([u, i]) => [u, (i as RequestInit).method, JSON.parse((i as RequestInit).body as string)])).toEqual([
      ["/api/library/folders/sets/prep", "POST", { requestedBy: "ui" }],
      ["/api/library/folders/club/prep", "POST", { requestedBy: "ui" }],
    ]);
    expect(ran).toEqual({ queued: 2, current: 1 });
    expect(queuedWords(ran)).toBe("2 preps queued on the analyser; 1 already had one on the way.");
    expect(queuedWords({ queued: 0, current: 0 })).toBe("Nothing new to run.");
  });

  it("offers nothing when nothing is stale", () => {
    expect(staleOffer({ stale: [] })).toBeNull();
  });
});

describe("binding a folder", () => {
  it("sends the prep's id, or null for the default, and offers to prep what is already there", async () => {
    const fetch = vi.fn().mockImplementation(() => Promise.resolve(answer(200, { folder: "sets", prep: "standup-set", bound: true, waiting: ["sets/a.mp4", "sets/b.mp4"] })));
    vi.stubGlobal("fetch", fetch);
    const bound = await api.bindFolder("sets", bindingFor("standup-set"));
    expect(fetch.mock.calls[0]?.[0]).toBe("/api/library/folders/sets/prep-binding");
    expect(JSON.parse((fetch.mock.calls[0]?.[1] as RequestInit).body as string)).toEqual({ prep: "standup-set" });
    expect((fetch.mock.calls[0]?.[1] as RequestInit).method).toBe("PUT");
    expect(bindingOffer(bound)).toEqual({ count: 2, label: "Get the 2 already here ready" });
    await api.bindFolder("sets", bindingFor("default"));
    expect(JSON.parse((fetch.mock.calls[1]?.[1] as RequestInit).body as string)).toEqual({ prep: null });
    expect(bindingOffer({ folder: "sets", waiting: [] })).toBeNull();
  });
});

describe("a recording's steps", () => {
  const prep: Recording["prep"] = {
    recipe: "sets",
    steps: [
      { id: "words", capability: "words", module: "words.parakeet", why: "words.parakeet: the only one", state: "done", progress: null },
      { id: "laughter", capability: "audio-events", module: "audio-events.soundanalysis", why: "", state: "running", progress: { phase: "classify", fraction: 0.42, detail: null } },
      { id: "speakers", capability: "speakers", module: null, why: "No speakers module can run here.", state: "unavailable", progress: null },
    ],
  };
  const plan: RecordingPrepPlan = {
    recording: "sets/a.mp4",
    recipe: "sets",
    errors: [],
    steps: [
      { id: "words", capability: "words", implicit: false, module: "words.parakeet", state: "queued", why: null, passedOver: [] },
      { id: "laughter", capability: "audio-events", implicit: false, module: "audio-events.soundanalysis", state: "queued", why: null, passedOver: [] },
      { id: "speakers", capability: "speakers", implicit: false, module: null, state: "unavailable", why: "No speakers module can run here.", passedOver: [{ module: "speakers.sherpa", why: "can't run here: no uv" }] },
      { id: "bits", capability: "sections", implicit: false, module: "sections.claude", state: "queued", why: null, passedOver: [] },
    ],
  };

  it("shows a done step its plan would run again as stale, one never run as not run, and the job's progress", () => {
    const shown = shownSteps(prep, plan);
    expect(shown.map((s) => [s.id, s.state])).toEqual([
      ["words", "stale"],
      ["laughter", "running"],
      ["speakers", "unavailable"],
      ["bits", "not run"],
    ]);
    expect(shown[1]).toMatchObject({ fraction: 0.42, phase: "classify" });
    expect(shown[2]).toMatchObject({ why: "No speakers module can run here.", passedOver: [{ module: "speakers.sherpa" }] });
  });

  it("without a plan yet, or with one of another prep, shows what the recording says", () => {
    expect(shownSteps(prep, null).map((s) => s.state)).toEqual(["done", "running", "unavailable"]);
    expect(shownSteps(prep, { ...plan, recipe: "default" }).map((s) => s.state)).toEqual(["done", "running", "unavailable"]);
    expect(shownSteps(null, plan).map((s) => s.state)).toEqual(["not run", "not run", "unavailable", "not run"]);
  });

  it("re-runs one step with steps and force", async () => {
    const fetch = vi.fn().mockResolvedValue(answer(202, { kind: "prep", id: "j1" }));
    vi.stubGlobal("fetch", fetch);
    await api.prepRecording("sets/a b.mp4", ["words"], true);
    expect(fetch.mock.calls[0]?.[0]).toBe("/api/library/recordings/sets/a%20b.mp4/prep");
    expect(JSON.parse((fetch.mock.calls[0]?.[1] as RequestInit).body as string)).toEqual({ steps: ["words"], force: true, requestedBy: "ui" });
  });
});

describe("shownSteps' Made by (352)", () => {
  it("carries what asked for a step's prep from its record, and nothing for a step that never ran", () => {
    const madeBy = { by: "claude" as const, at: "2026-11-01T12:00:00.000Z", tool: "prep" };
    const prep = { recipe: "p", steps: [{ id: "words", capability: "words", module: "words.parakeet", why: "", state: "done" as const, progress: null, madeBy }] };
    const plan = { recipe: "p", steps: [{ id: "words", capability: "words", module: "words.parakeet", why: "", state: "skipped" as const, passedOver: [] }, { id: "bits", capability: "bits", module: null, why: "", state: "queued" as const, passedOver: [] }], errors: [] } as never;
    const shown = shownSteps(prep, plan);
    expect(shown.find((s) => s.id === "words")!.madeBy).toEqual(madeBy);
    expect(shown.find((s) => s.id === "bits")!.madeBy).toBeUndefined();
  });
});

describe("a Prep workflow written back as its recipe", () => {
  const recipe: PrepRecipe = {
    id: "standup-set",
    name: "Stand-up set",
    steps: [
      { id: "words", capability: "words" },
      { id: "bits", capability: "sections", use: "sections.claude", from: { words: "words" }, params: { label: "bit", prompt: "old" } },
    ],
    queries: [],
    from: { preset: "sections-claude/standup-set", hash: "h" },
  };
  const caps: Record<string, string> = { "words.parakeet": "words", "sections.claude": "sections", "speakers.sherpa": "speakers" };
  const capabilityOf = (node: string) => caps[node];

  it("keeps every other field of the recipe and each step's own fields, and takes the draft's params", () => {
    const draft = { nodes: [{ id: "words", node: "words.parakeet" }, { id: "bits", node: "sections.claude", params: { label: "bit", prompt: "new" } }] };
    const made = recipeOf(draft, { ...recipe, behind: { preset: "x", changed: [] } }, [], capabilityOf);
    expect(made).toEqual({ ...recipe, steps: [{ id: "words", capability: "words" }, { id: "bits", capability: "sections", use: "sections.claude", from: { words: "words" }, params: { label: "bit", prompt: "new" } }] });
    expect(recipe.steps[1]!.params).toEqual({ label: "bit", prompt: "old" });
  });

  it("drops a node removed and a node prep added, writes a part added as a pinned step, and keeps the draft's order", () => {
    const draft = { nodes: [{ id: "bits", node: "sections.claude", params: { prompt: "p" } }, { id: "probe", node: "probe.ffprobe" }, { id: "speakers-sherpa", node: "speakers.sherpa" }] };
    const made = recipeOf(draft, recipe, ["probe"], capabilityOf);
    expect(made.steps.map((s) => s.id)).toEqual(["bits", "speakers"]);
    expect(made.steps[1]).toEqual({ id: "speakers", capability: "speakers", use: "speakers.sherpa" });
  });

  it("makes a step of a node prep added once the owner gave it params, and numbers a second part of a capability", () => {
    const draft = { nodes: [{ id: "words", node: "words.parakeet" }, { id: "probe", node: "probe.ffprobe", params: { x: 1 } }, { id: "words-2", node: "words.parakeet" }] };
    const made = recipeOf(draft, recipe, ["probe"], (n) => (n === "probe.ffprobe" ? "probe" : caps[n]));
    expect(made.steps).toEqual([{ id: "words", capability: "words" }, { id: "probe", capability: "probe", use: "probe.ffprobe", params: { x: 1 } }, { id: "words-2", capability: "words", use: "words.parakeet" }]);
    expect(() => recipeOf({ nodes: [{ id: "x", node: "cut.composition" }] }, recipe, [], capabilityOf)).toThrow(/not a Get ready part/);
  });

  it("finds the recipe in the store first, else in a shipped preset, and says which preset a new copy comes from", () => {
    const preset = { id: "standup-set", shippedBy: "sections-claude", file: "f", recipe, error: null };
    expect(sourceOf("standup-set", [recipe], [preset])).toEqual({ recipe, preset: null });
    expect(sourceOf("standup-set", [], [preset])).toEqual({ recipe, preset: "sections-claude/standup-set" });
    expect(sourceOf("nope", [recipe], [preset])).toBeNull();
  });

  it("sends the preset a new copy came from as ?preset=", async () => {
    const fetchMock = vi.fn(async (_url: string) => answer(200, { prep: recipe, stale: [] }));
    vi.stubGlobal("fetch", fetchMock);
    await api.savePrep(recipe, "sections-claude/standup-set");
    expect(fetchMock.mock.calls[0]![0]).toBe("/api/preps/standup-set?preset=sections-claude%2Fstandup-set");
    await api.savePrep(recipe);
    expect(fetchMock.mock.calls[1]![0]).toBe("/api/preps/standup-set");
  });
});
