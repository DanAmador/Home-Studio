import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import type { PrepRecipe } from "@homestudio/contract/prep";
import { evaluateNamed, type EvalWord, type NamedTrackQuery, type Segment, type Span, trackLines, type TrackEdits } from "@homestudio/contract/tracks";
import { PrepCatalog } from "../src/prep/catalog";
import { queryReads } from "../src/prep/plan";
import { validateRecipe } from "../src/prep/recipes";
import { PrepRunner } from "../src/prep/runner";
import { loadTracks } from "../src/tracks/body";
import { emptyEdits } from "../src/tracks/edits";
import { readTracks } from "../src/tracks/reader";
import { fixtureLibrary, manifest, writeModule } from "./prep-fixtures";
// The module is a plain command with no dependencies, so its own helpers are imported as it is.
// @ts-expect-error a .mjs file with no types
import { linesOf, segmentsOf } from "../../prep-modules/sections-claude/sections.mjs";

/**
 * The sections.claude module (ticket 162) through the runner, on a fixture transcript and a saved query of laughs, with a
 * fake agent: a node script that answers fixed JSON in the shape the Claude CLI's `--output-format json` gives. What a
 * section is is a param, so the same module and the same code run the stand-up preset's bits and the podcast preset's topics.
 */

const MODULE = path.resolve(__dirname, "../../prep-modules/sections-claude");
const REC = "inbox/clip.mp4";

/** What the speaker says, each line starting at its time: words 0.4 s long, one after the other. */
const LINES: [number, string][] = [
  [0, "Thanks for coming out tonight."],
  [3, "I bought a bicycle."],
  [5, "It bought me back."],
  [8, "Anyway I have a dog."],
  [10, "The dog hates bicycles."],
  [12, "So I sold the bicycle."],
  [17, "Thank you good night."],
];
const WORDS = LINES.flatMap(([at, text], l) => text.split(" ").map((t, i) => ({ id: `w${l}-${i}`, text: t, start: Math.round((at + i * 0.4) * 10) / 10, end: Math.round((at + i * 0.4 + 0.4) * 10) / 10 })));
/** A laugh on the last line of each bit: the first runs on into the next bit's first line, the last comes in on its closer's last words. */
const LAUGHS = [
  { id: "l1", label: "laugh", start: 6.3, end: 9 },
  { id: "l2", label: "laugh", start: 13.8, end: 16 },
  { id: "l3", label: "laugh", start: 17.8, end: 20 },
];

const WORDS_FAKE = `
import { readFileSync, writeFileSync } from "node:fs";
const req = JSON.parse(readFileSync(0, "utf8"));
writeFileSync(req.outputs.transcript, JSON.stringify({ words: ${JSON.stringify(WORDS)} }));
console.log(JSON.stringify({ done: {} }));
`;
const SOUNDS_FAKE = `
import { readFileSync, writeFileSync } from "node:fs";
const req = JSON.parse(readFileSync(0, "utf8"));
writeFileSync(req.outputs.sounds, JSON.stringify(${JSON.stringify(LAUGHS)}));
console.log(JSON.stringify({ done: { labels: { sounds: ["laugh"] } } }));
`;
/** Counts its calls, keeps the prompt it was sent, and answers with what its answer file says (the CLI's envelope, unless it says RAW). */
const AGENT = `
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
const [, , answer, calls, prompt] = process.argv;
writeFileSync(prompt, readFileSync(0, "utf8"));
appendFileSync(calls, "call " + process.argv.slice(5).join(" ") + (process.env.HS_AGENT_ACCOUNT ? " account=" + process.env.HS_AGENT_ACCOUNT : "") + "\\n");
const said = readFileSync(answer, "utf8");
if (said.startsWith("EXIT")) { console.error("the login has expired"); process.exit(1); }
if (said.startsWith("ERROR ")) console.log(JSON.stringify({ type: "result", subtype: "success", is_error: true, result: said.slice(6) }));
else console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: said }));
`;

const ANSWER = {
  sections: [
    { start: 2, end: 3, title: "The bicycle", kind: "one-liners", tags: ["Bicycle", "pun", "bicycle"], closer: 3, standsAlone: true, callbackTo: null },
    { start: 4, end: 6, title: "The dog", kind: "story", tags: [], closer: 6, standsAlone: false, callbackTo: 1 },
    { start: 7, end: 7, title: "Good night", kind: "outro", closer: 7, standsAlone: true },
  ],
};

const laughs: NamedTrackQuery = {
  id: "laughs",
  handle: "laughs",
  returns: "spans",
  params: { min: { value: 1, min: 0 } },
  query: { op: "minLength", of: { op: "spans", track: "sounds", labels: ["laugh"] }, seconds: { param: "min" } },
};
const scored: NamedTrackQuery = {
  id: "bits-scored",
  handle: "bits-scored",
  returns: "spans",
  query: { op: "score", of: { op: "spans", track: "bits" }, measures: { laughsPerMinute: { count: { op: "ref", handle: "laughs" }, perMinute: true }, longest: { longest: { op: "ref", handle: "laughs" } } } },
};

/** The stand-up preset's shape in a fixture: words, sounds, and bits that take the laughs. */
const recipe = (params: Record<string, unknown> = {}): PrepRecipe => ({
  id: "bits",
  name: "Bits",
  queries: [laughs, scored],
  steps: [
    { id: "words", capability: "words" },
    { id: "sounds", capability: "sounds" },
    { id: "bits", capability: "sections", from: { spans: "query:laughs" }, outputs: { sections: "bits" }, params: { label: "bit", kinds: ["one-liners", "story", "outro"], snapToSpanEnd: true, prompt: "one routine of a set, ending on its closer.", ...params } },
  ],
});

let f: Awaited<ReturnType<typeof fixtureLibrary>>;
let saved: TrackEdits["params"];
const files = (name: string) => path.join(f.base, name);
const meta = (name: string) => path.join(f.root, "inbox", ".meta", `clip.mp4.${name}`);
const json = async <T>(file: string) => JSON.parse(await readFile(file, "utf8")) as T;
const calls = async () => (await readFile(files("calls.log"), "utf8").catch(() => "")).split("\n").filter(Boolean);
const answer = (text: string | object) => writeFile(files("answer.txt"), typeof text === "string" ? text : JSON.stringify(text));

async function runner(agent: string[] | null | "fake" = "fake", folders: string[] = [], agentEnv?: Record<string, string>): Promise<PrepRunner> {
  await writeModule(f.modules, manifest({ id: "words.fake", takes: [{ name: "recording", kind: "recording" }], makes: [{ name: "transcript", kind: "words" }] }), WORDS_FAKE);
  await writeModule(f.modules, manifest({ id: "sounds.fake", takes: [{ name: "recording", kind: "recording" }], makes: [{ name: "sounds", kind: "events", labels: ["laugh"] }] }), SOUNDS_FAKE);
  await writeFile(files("agent.mjs"), AGENT);
  const catalog = new PrepCatalog({ folders: [f.modules, MODULE, ...folders] });
  await catalog.scan();
  const argv = agent === "fake" ? [process.execPath, files("agent.mjs"), files("answer.txt"), files("calls.log"), files("prompt.txt")] : agent;
  return new PrepRunner({ library: f.library, root: f.root, cacheDir: f.cacheDir, catalog, tools: { agent: argv }, agentEnv, edits: async (rec) => ({ ...emptyEdits(rec), params: saved }) });
}

beforeEach(async () => {
  f = await fixtureLibrary();
  saved = {};
  await answer(ANSWER);
});

const state = (r: Awaited<ReturnType<PrepRunner["run"]>>, id = "bits") => r.steps.find((s) => s.id === id)!;

describe("sections.claude through the runner, with a fake agent", () => {
  it("writes the sections as a segments track, ends them on the laugh after, and reads back through the tracks and queries", async () => {
    const run = await (await runner()).run(REC, recipe());
    expect(run.steps.map((s) => [s.id, s.state, s.error])).toEqual([["words", "done", null], ["sounds", "done", null], ["bits", "done", null]]);
    const body = await json<Segment[]>(meta("bits.json"));
    expect(body).toEqual([
      // Each starts 0.15 s before its first word; ends on the laugh after "back.", but not past where the dog bit starts at 7.85.
      { id: "bits-1", label: "bit", start: 2.85, end: 7.85, title: "The bicycle", tags: ["bicycle", "pun"], attrs: { kind: "one-liners", closerLine: 3, startLine: 2, endLine: 3, standsAlone: true } },
      { id: "bits-2", label: "bit", start: 7.85, end: 16.85, title: "The dog", attrs: { kind: "story", closerLine: 6, startLine: 4, endLine: 6, standsAlone: false, callbackTo: "bits-1" } },
      // The laugh begins on "good" and runs past the last word.
      { id: "bits-3", label: "bit", start: 16.85, end: 21, title: "Good night", attrs: { kind: "outro", closerLine: 7, startLine: 7, endLine: 7, standsAlone: true } },
    ].map((s) => JSON.parse(JSON.stringify(s))));

    const index = await json<{ tracks: { id: string; kind: string; labels: string[]; made: { module: string; params: Record<string, unknown> } }[] }>(meta("tracks.json"));
    expect(index.tracks.find((t) => t.id === "bits")).toMatchObject({ kind: "segments", labels: ["bit"], made: { module: "sections.claude", params: { label: "bit", snapToSpanEnd: true } } });

    // The prompt the agent got: what a bit is, the kinds, the lines, and the laughs written in where they begin.
    const prompt = await readFile(files("prompt.txt"), "utf8");
    expect(prompt).toContain("What a bit is here: one routine of a set, ending on its closer.");
    expect(prompt).toContain('exactly one of: "one-liners", "story", "outro"');
    expect(prompt).toContain("3 0:05 It bought me back. [LAUGHS 1 2.7s]");
    expect(prompt).toContain("6 0:12 So I sold the bicycle. [LAUGHS 2 2.2s]");
    expect(prompt).toContain("7 0:17 Thank you [LAUGHS 3 2.2s] good night.");
    expect((await calls()).length).toBe(1);

    // The engine reads it as a segments track, and a score query over it works: the laugh score is never stored.
    const read = readTracks(await loadTracks(path.join(f.root, "inbox", ".meta"), REC, 20), emptyEdits(REC), recipe().queries);
    const bits = read.tracks.find((t) => t.id === "bits");
    expect(bits).toMatchObject({ kind: "segments", labels: ["bit"] });
    const spans = evaluateNamed("bits-scored", read.set).result as Span[];
    expect(spans.map((s) => [s.start, s.end])).toEqual([[2.85, 7.85], [7.85, 16.85], [16.85, 21]]);
    expect(spans.every((s) => s.scores && "laughsPerMinute" in s.scores)).toBe(true);
    expect(spans[1]!.scores!.longest).toBeGreaterThan(spans[0]!.scores!.longest!);
  });

  it("ends a bit on the laugh a room recorder heard too, given as moreSpans in this recording's seconds (two-new-shows 424)", async () => {
    // The room's laugh after "good night." runs on to 23 s, past the stage mic's (20 s); one inside the dog bit overlaps the mic's and is one marker.
    await (await runner()).run(REC, recipe({ moreSpans: [{ start: 13.5, end: 15 }, { start: 18.5, end: 23 }] }));
    const body = await json<Segment[]>(meta("bits.json"));
    expect(body.map((s) => [s.id, s.start, s.end])).toEqual([["bits-1", 2.85, 7.85], ["bits-2", 7.85, 16.85], ["bits-3", 16.85, 24]]);
    const prompt = await readFile(files("prompt.txt"), "utf8");
    expect(prompt).toContain("6 0:12 So I sold the [LAUGHS 2 2.5s] bicycle.");
    expect(prompt).toContain("7 0:17 Thank you [LAUGHS 3 5.2s] good night.");
  });

  it("is a hit while nothing changed, and goes stale, never re-running by itself, when the owner moves the bar", async () => {
    const r = await runner();
    await r.run(REC, recipe());
    expect((await r.run(REC, recipe())).steps.map((s) => s.hit)).toEqual([true, true, true]);
    expect((await calls()).length).toBe(1);

    // A laugh must now be 2.8 s: none is. Nothing runs until asked.
    saved = { laughs: { min: 2.8 } };
    expect((await calls()).length).toBe(1);
    const preview = await r.preview(REC, recipe());
    expect(state(preview).state).toBe("queued");
    const again = await r.run(REC, recipe());
    expect(state(again).state).toBe("done");
    expect(await json<Segment[]>(meta("bits.json"))).toMatchObject([{ end: 6.6 }, { end: 14 }, { end: 18.6 }]);
    expect((await calls()).length).toBe(2);
  });

  it("flags a section outside the lengths asked for, and fills what the prompt says in with the params", async () => {
    const run = await (await runner()).run(REC, recipe({ minSeconds: 6, maxSeconds: 7.5, label: "topic", kinds: [] }));
    expect(state(run).state).toBe("done");
    const body = await json<Segment[]>(meta("bits.json"));
    expect(body.map((s) => [s.id, s.label, s.attrs?.tooShort, s.attrs?.tooLong])).toEqual([["bits-1", "topic", true, undefined], ["bits-2", "topic", undefined, true], ["bits-3", "topic", true, undefined]]);
    expect(await readFile(files("prompt.txt"), "utf8")).toContain("What a topic is here:");
    expect(await readFile(files("prompt.txt"), "utf8")).toContain("a short kind of your own");
  });

  it("names each bit's performer when the step's performer param says how, and otherwise asks for none", async () => {
    const r = await runner();
    await answer({ sections: ANSWER.sections.map((x, i) => ({ ...x, performer: ["MC", " Juni ", null][i] })) });
    await r.run(REC, recipe({ performer: "who is on stage, as the host names them, or host for the host." }));
    // The host however it is written is "host"; a name is trimmed; none is left off the attrs.
    expect((await json<Segment[]>(meta("bits.json"))).map((s) => s.attrs?.performer)).toEqual(["host", "Juni", undefined]);
    const prompt = await readFile(files("prompt.txt"), "utf8");
    expect(prompt).toContain('"performer":"…"');
    expect(prompt).toContain("- performer: who is on stage, as the host names them, or host for the host.");

    // No param: the prompt says nothing of a performer.
    await (await runner()).run(REC, recipe());
    expect(await readFile(files("prompt.txt"), "utf8")).not.toContain("performer");
  });

  it("tells Claude the bill when the step has a cast, so a garbled introduction maps to a name on it and the host's own name is the host", async () => {
    const r = await runner();
    const performer = "who is on stage, as the host names them, or host for the host.";
    await answer({ sections: ANSWER.sections.map((x, i) => ({ ...x, performer: ["Nathan", "Junie", "comedian 1"][i] })) });
    await r.run(REC, recipe({ performer, cast: "MC: Nathan; comedians: Juni, Kira and Ben" }));
    const prompt = await readFile(files("prompt.txt"), "utf8");
    expect(prompt).toContain("- performer: who is on stage, as the host names them, or host for the host. The bill of this gig: the host is Nathan (write \"host\" for them); the comedians are Juni, Kira, Ben.");
    expect(prompt).toContain("exactly as the bill spells them");
    expect(prompt).toContain("map a garbled introduction to the closest name on the bill");
    // The take may open mid-host-set: the host is whoever brings up the comedians, before the first introduction too.
    expect(prompt).toContain("every line before the first introduction in this transcript is the host's");
    // The host's name on the bill is "host"; a name off the bill is kept as Claude wrote it (the check is the prompt's, not the code's).
    expect((await json<Segment[]>(meta("bits.json"))).map((s) => s.attrs?.performer)).toEqual(["host", "Junie", "comedian 1"]);

    // Without a bill the preset's own performer line holds the host rule.
    const preset = await json<PrepRecipe>(path.join(MODULE, "presets", "standup-set.json"));
    expect(preset.steps.find((x) => x.id === "bits")!.params!.performer).toContain("Whoever brings up a comedian is the host, also before that line");

    // A bill not in that shape is told as it was written; no cast leaves the performer line alone; a cast with no performer line asks for none.
    await r.run(REC, recipe({ performer, cast: "Nathan hosts, then Juni, Kira" }));
    expect(await readFile(files("prompt.txt"), "utf8")).toContain("The bill of this gig: Nathan hosts, then Juni, Kira. Write a comedian");
    await r.run(REC, recipe({ performer }));
    expect(await readFile(files("prompt.txt"), "utf8")).not.toContain("bill");
    await r.run(REC, recipe({ cast: "host: Nathan" }));
    expect(await readFile(files("prompt.txt"), "utf8")).not.toContain("performer");
  });

  it("takes a cast a run gives a step over the recipe's, keeps it in the record so the plan checked later is the one that ran, and refuses a step the recipe hasn't", async () => {
    const r = await runner();
    const performer = "who is on stage, as the host names them, or host for the host.";
    const bill = { bits: { cast: "host: Nathan; comedians: Juni, Kira" } };
    await r.run(REC, recipe({ performer }), { params: bill });
    expect(await readFile(files("prompt.txt"), "utf8")).toContain("the host is Nathan");
    expect((await json<{ params?: unknown }>(meta("prep.json"))).params).toEqual(bill);
    // The same recipe asked about again, with no params, plans with the ones that ran: nothing stale, nothing to run.
    expect(state(await r.preview(REC, recipe({ performer }))).state).toBe("done");
    // A run that gives none (`{}`) is a different plan: the bits are made again, without the bill, and that is what is kept.
    expect(state(await r.preview(REC, recipe({ performer }), { params: {} })).state).toBe("queued");
    await r.run(REC, recipe({ performer }), { params: {} });
    expect(await readFile(files("prompt.txt"), "utf8")).not.toContain("bill");
    expect(state(await r.preview(REC, recipe({ performer }))).state).toBe("done");
    expect((await calls()).length).toBe(2);
    await expect(r.run(REC, recipe({ performer }), { params: { sections: { cast: "x" } } })).rejects.toThrow(/has no step "sections" to give params/);
  });

  it("asks on the model the engine's command names, unless the step's model param says another", async () => {
    const fake = [process.execPath, files("agent.mjs"), files("answer.txt"), files("calls.log"), files("prompt.txt")];
    const r = await runner([...fake, "--model", "sonnet"]);
    await r.run(REC, recipe());
    await r.run(REC, recipe({ model: "opus" }));
    const [first, second] = await calls();
    expect(first).toMatch(/^call --model sonnet -p /);
    expect(second).toMatch(/^call --model opus -p /);
    expect(second).not.toContain("sonnet");
  });

  it("gives the agent's account only to the module that uses the agent, in its environment and never in a request", async () => {
    const r = await runner("fake", [], { HS_AGENT_ACCOUNT: "/accounts/personal" });
    // The words module doesn't use the agent: what it was handed, environment and request, is kept to look at.
    await writeModule(f.modules, manifest({ id: "words.fake", takes: [{ name: "recording", kind: "recording" }], makes: [{ name: "transcript", kind: "words" }] }), `${WORDS_FAKE}
writeFileSync(${JSON.stringify(files("words-saw.json"))}, JSON.stringify({ account: process.env.HS_AGENT_ACCOUNT ?? null, request: req }));
`);
    expect(state(await r.run(REC, recipe())).state).toBe("done");
    expect(await calls()).toEqual([expect.stringMatching(/ account=\/accounts\/personal$/)]);
    const saw = await readFile(files("words-saw.json"), "utf8");
    expect(JSON.parse(saw).account).toBeNull();
    expect(saw).not.toContain("/accounts/personal");
  });

  it("answers skipped when the engine has no agent, and writes nothing", async () => {
    const run = await (await runner(null)).run(REC, recipe());
    expect(state(run).state).toBe("skipped");
    expect(state(run).why).toMatch(/No agent is configured/);
    expect(await readFile(meta("bits.json"), "utf8").catch(() => null)).toBeNull();
  });

  describe("a bad answer fails the step, and says what is wrong", () => {
    const fails = async (said: string | object, message: RegExp) => {
      await answer(said);
      const run = await (await runner()).run(REC, recipe());
      expect(state(run).state).toBe("failed");
      expect(state(run).error).toMatch(message);
      // Nothing half-written is left beside the recording.
      expect(await readFile(meta("bits.json"), "utf8").catch(() => null)).toBeNull();
      expect(await readFile(`${meta("bits.json")}.part`, "utf8").catch(() => null)).toBeNull();
    };
    const one = (over: Record<string, unknown>) => ({ sections: [{ start: 2, end: 3, title: "A", kind: "story", ...over }] });

    it("not JSON", () => fails("Sure! Here are the bits I found.", /answer is not JSON\. It began: "Sure! Here are the bits/));
    it("no sections list", () => fails({ bits: [] }, /no "sections" list/));
    it("a line that isn't in the transcript", () => fails(one({ end: 9 }), /Section 1 .* runs from line 2 to line 9, and the transcript has lines 1 to 7/));
    it("a kind that isn't allowed", () => fails(one({ kind: "rant" }), /kind "rant", and the allowed kinds are "one-liners", "story", "outro"/));
    it("no title", () => fails(one({ title: " " }), /Section 1 .* has no title/));
    it("two sections that overlap", () =>
      fails({ sections: [{ start: 2, end: 4, title: "A", kind: "story" }, { start: 4, end: 6, title: "B", kind: "story" }] }, /Sections 1 \(lines 2 to 4, "A"\) and 2 \(lines 4 to 6, "B"\) overlap/));
    it("an agent that fails", () => fails("ERROR Credit balance is too low", /The agent failed: Credit balance is too low/));
    it("an agent that ends without an answer", () => fails("EXIT", /ended with code 1 and no answer\..*the login has expired/));
    it("an agent that isn't there", async () => {
      const run = await (await runner(["/nonexistent/claude"])).run(REC, recipe());
      expect(state(run).error).toMatch(/could not be started \(\/nonexistent\/claude\)/);
    });
  });

  it("leaves out a callback that points forward, and says so", async () => {
    await answer({ sections: [{ start: 2, end: 3, title: "A", kind: "story", callbackTo: 2 }, { start: 4, end: 6, title: "B", kind: "story", callbackTo: 1 }] });
    const run = await (await runner()).run(REC, recipe());
    expect(state(run).state).toBe("done");
    const body = await json<Segment[]>(meta("bits.json"));
    expect(body.map((s) => s.attrs?.callbackTo)).toEqual([undefined, "bits-1"]);
  });

  it("runs the podcast preset's topics with no spans at all, and the module knows nothing of bits", async () => {
    const preset = await json<PrepRecipe>(path.join(MODULE, "presets/podcast.json"));
    expect(validateRecipe(preset)).toEqual(preset);
    // The preset's own probe, audio and peaks steps are not in this fixture's catalog: the sections step alone, on the fake words.
    const topics = preset.steps.find((s) => s.id === "topics")!;
    await answer({ sections: [{ start: 1, end: 7, title: "Everything", kind: "topic", standsAlone: true }] });
    const run = await (await runner()).run(REC, { id: "podcast", name: "Podcast", steps: [{ id: "words", capability: "words" }, topics] });
    expect(run.steps.map((s) => [s.id, s.state, s.error])).toEqual([["words", "done", null], ["topics", "done", null]]);
    const body = await json<Segment[]>(meta("topics.json"));
    expect(body).toMatchObject([{ id: "topics-1", label: "topic", start: 0, end: 18.6, title: "Everything" }]);
    const prompt = await readFile(files("prompt.txt"), "utf8");
    expect(prompt).toContain("What a topic is here: one subject the speakers spend a stretch on");
    expect(prompt).not.toMatch(/LAUGH|MARKER|\[[A-Z]+ \d/);
  });

  it("takes a second sections step beside the first, each its own track", async () => {
    const both: PrepRecipe = {
      ...recipe(),
      steps: [...recipe().steps, { id: "topics", capability: "sections", outputs: { sections: "topics" }, params: { label: "topic" } }],
    };
    const r = await runner();
    await answer({ sections: [{ start: 2, end: 3, title: "A", kind: "one-liners" }] });
    const run = await r.run(REC, both);
    expect(run.steps.map((s) => [s.id, s.state])).toEqual([["words", "done"], ["sounds", "done"], ["bits", "done"], ["topics", "done"]]);
  });

  /** A shipped preset's sections step run on the fixture's words and laughs (its own probe, audio and laughter steps aren't in this catalog). */
  const presetRun = async (name: string, over: Record<string, unknown> = {}, cast?: string) => {
    const preset = await json<PrepRecipe>(path.join(MODULE, "presets", `${name}.json`));
    expect(validateRecipe(preset)).toEqual(preset);
    const step = preset.steps.find((s) => s.capability === "sections")!;
    const run = await (await runner()).run(REC, { id: name, name, queries: [laughs], steps: [{ id: "words", capability: "words" }, { id: "sounds", capability: "sounds" }, { ...step, params: { ...step.params, ...over } }] }, cast ? { params: { [step.id]: { cast } } } : undefined);
    return { step, run, prompt: await readFile(files("prompt.txt"), "utf8"), body: await json<Segment[]>(meta(`${step.outputs!.sections}.json`)).catch(() => null) };
  };

  it("runs the Improv scenes preset (two-new-shows 412): its prompt reaches Claude, every moment it gives is kept, each labelled by its kind, one past the flag said so", async () => {
    await answer({ sections: [{ start: 2, end: 3, title: "Das Fahrrad", kind: "scene", closer: 3, standsAlone: true }, { start: 4, end: 6, title: "Der Hund", kind: "bit", closer: 6, standsAlone: true }] });
    const { step, run, prompt, body } = await presetRun("improv-scenes", { flagSeconds: 6 });
    expect(state(run).state).toBe("done");
    expect(step).toMatchObject({ id: "bits", from: { spans: "query:laughs" }, outputs: { sections: "moments" }, params: { kinds: ["scene", "bit"], maxSeconds: 180, flagSeconds: 90, kindInTitle: true } });
    expect(prompt).toContain(`What a moment is here: ${String(step.params!.prompt)}`);
    expect(prompt).toContain("it starts on the line where its suggestion is asked for or given");
    expect(prompt).toContain("there is no most");
    expect(prompt).toContain('exactly one of: "scene", "bit"');
    expect(prompt).toContain("at least 10 s and at most 180 s");
    expect(prompt).toContain("in the language of the transcript");
    expect(prompt).toContain("do not overlap");
    // The scene ends on its laugh (5 s); the bit runs 8 to 16 s, past the 6 s flag.
    expect(body!.map((s) => [s.title, s.start, s.end, s.attrs?.kind, s.attrs?.long])).toEqual([["scene · Das Fahrrad", 2.85, 7.85, "scene", undefined], ["bit · Der Hund · over 6 s", 7.85, 17, "bit", true]]);
    // The stand-up preset's step words nothing of it: no flag, no kind in its titles.
    const standup = await json<PrepRecipe>(path.join(MODULE, "presets/standup-set.json"));
    expect(Object.keys(standup.steps.find((s) => s.id === "bits")!.params!)).not.toEqual(expect.arrayContaining(["flagSeconds"]));
  });

  it("runs the Advice panel preset (two-new-shows 412): a round and an answer inside it are both kept, the round ending on its own laugh, and the cast reaches the prompt", async () => {
    await answer({ sections: [{ start: 2, end: 3, title: "Er schnarcht (Kira)", kind: "answer", closer: 3 }, { start: 2, end: 6, title: "Er schnarcht", kind: "round", closer: 6 }, { start: 7, end: 7, title: "Gute Nacht", kind: "answer" }] });
    const { step, run, prompt, body } = await presetRun("advice-panel", {}, "host: Omar Calder; advisors: Kira, Nathan");
    expect(state(run).state).toBe("done");
    expect(step.params).toMatchObject({ kinds: ["round", "answer"], nested: true, kindInTitle: true });
    expect(prompt).toContain(`What a moment is here: ${String(step.params!.prompt)}`);
    expect(prompt).toContain("One may lie wholly inside another");
    expect(prompt).toContain("Who is in it: host: Omar Calder; advisors: Kira, Nathan. Write a name exactly as it is spelled here");
    expect(prompt).not.toContain("performer");
    // The round comes first and ends on its laugh at 16 s, not where the answer inside it starts; the answer ends on the whole of its own
    // laugh (to 9 s) and a breath, the line said over it (8 to 10 s) kept whole (502): what starts inside its round is no next moment for it.
    expect(body!.map((s) => [s.title, s.start, s.end])).toEqual([["round · Er schnarcht", 2.85, 16.85], ["answer · Er schnarcht (Kira)", 2.85, 10], ["answer · Gute Nacht", 16.85, 21]]);

    // Nested still refuses two that overlap with neither inside the other (another param, so the step isn't a hit).
    await answer({ sections: [{ start: 2, end: 4, title: "A", kind: "round" }, { start: 3, end: 6, title: "B", kind: "answer" }] });
    expect(state((await presetRun("advice-panel", { minSeconds: 1 })).run).error).toMatch(/Sections 1 \(lines 2 to 4, "A"\) and 2 \(lines 3 to 6, "B"\) overlap, and neither lies inside the other/);
  });

  it("ships presets that are valid preps, and the stand-up one names the laughs", async () => {
    for (const name of ["standup-set", "podcast", "improv-scenes", "advice-panel"]) {
      const preset = await json<PrepRecipe>(path.join(MODULE, "presets", `${name}.json`));
      expect(validateRecipe(preset)).toEqual(preset);
    }
    const standup = await json<PrepRecipe>(path.join(MODULE, "presets/standup-set.json"));
    expect(standup.steps.map((s) => s.id)).toEqual(["probe", "audio", "peaks", "words", "laughter", "bits"]);
    // A panel is several people: the advice one finds who speaks and who is where, so Finish shorts' camera follows them (417).
    const advice = await json<PrepRecipe>(path.join(MODULE, "presets/advice-panel.json"));
    expect(advice.steps.map((s) => s.capability)).toEqual(expect.arrayContaining(["speakers", "people"]));
    // Improv scenes are several people too (428): its prep finds them, so the camera follows whoever talks in a scene.
    const improv = await json<PrepRecipe>(path.join(MODULE, "presets/improv-scenes.json"));
    expect(improv.steps.map((s) => s.capability)).toEqual(expect.arrayContaining(["speakers", "people"]));
    expect(standup.steps.at(-1)).toMatchObject({ capability: "sections", from: { spans: "query:laughs" }, outputs: { sections: "bits" }, params: { snapToSpanEnd: true } });
    expect(standup.queries!.map((q) => q.handle)).toEqual(["laugh-curve", "laughs", "laughs-scored", "bits-scored"]);
  });

  it("scores the stand-up bits on a bar of their own, so ranking them never moves the bar the bits are cut on (prep-recipes#181 D8)", async () => {
    const standup = await json<PrepRecipe>(path.join(MODULE, "presets/standup-set.json"));
    const queries = standup.queries!;
    const scoring = queryReads(queries, "bits-scored").handles;
    expect(scoring).toContain("laughs-scored");
    expect(scoring).not.toContain("laughs");
    expect(queries.find((q) => q.handle === "laughs-scored")!.params!.bar).toMatchObject({ value: 0.6, bar: { op: "ref", handle: "laugh-curve" } });
    // The bits step reads the laughs and what they read: nothing of the scoring.
    const cutOn = queryReads(queries, standup.steps.find((s) => s.id === "bits")!.from!.spans!.slice("query:".length)).handles;
    expect(cutOn).toEqual(expect.arrayContaining(["laughs", "laugh-curve"]));
    expect(cutOn).not.toContain("laughs-scored");
  });
});

describe("the module's numbered lines", () => {
  it("are the contract's own trackLines, markers and speakers included", () => {
    const words: EvalWord[] = WORDS.map((w, i) => ({ ...w, ...(i % 7 < 3 ? { speaker: "S1" } : { speaker: "S2" }) }));
    const markers = [{ handle: "laughs", spans: LAUGHS.map((l) => ({ start: l.start, end: l.end })) }, { handle: "claps", spans: [{ start: 0.1, end: 2.5 }] }];
    const names = { S2: "Heckler" };
    expect(linesOf(words, markers, { names }).lines).toEqual(trackLines(words, markers, { names }));
    expect(linesOf(words, [], { gap: 0.3 }).lines).toEqual(trackLines(words, [], { gap: 0.3 }));
  });
});

/** Ticket 423: the stand-up night's cuts ended on a word of the next line. Sentences: closer 10-12 s, then the next sentence. */
describe("a snapped moment's end (two-new-shows 423)", () => {
  const sent = (start: number, end: number) => ({ start, end });
  const sec = (endLine: number) => [{ kind: "scene", title: "t", startLine: 1, endLine, closer: endLine, standsAlone: true, performer: null, callbackTo: null, tags: [] }];
  const end = (endLine: number, sentences: { start: number; end: number }[], spans: { start: number; end: number }[]) =>
    segmentsOf(sec(endLine), { sentences, spans, snap: true, label: "moment", prefix: "m", minSeconds: 0, maxSeconds: 0 }).segments[0]!.end;
  it("keeps a breath after the laugh, ending on it", () => expect(end(1, [sent(0, 12), sent(20, 22)], [{ start: 12.2, end: 14 }])).toBeCloseTo(15, 3));
  it("keeps about a second after a closer with no laugh", () => expect(end(1, [sent(0, 12), sent(20, 22)], [])).toBeCloseTo(13, 3));
  it("holds the laugh the host talked over, and a breath after it (502)", () => expect(end(1, [sent(0, 12), sent(12.3, 13), sent(20, 22)], [{ start: 12.1, end: 15 }])).toBeCloseTo(16, 3));
  it("stops on the next sentence's start when it comes straight after, not inside it", () => expect(end(1, [sent(0, 12), sent(12.05, 13)], [])).toBeCloseTo(12.05, 3));
});

/** Ticket 502: on Ask the Panel the host talks over the laugh, and 18 of 25 moments ended inside it. The closer ends at 2 s, the laugh 2.1-4 s. */
describe("a moment's end after a laugh someone talks over (two-new-shows 502)", () => {
  const w = (text: string, start: number, end: number) => ({ text, start, end });
  const closer = [w("That's", 0, 0.5), w("my", 0.5, 1), w("advice.", 1, 2)];
  const laugh = [{ start: 2.1, end: 4 }];
  const sec = [{ kind: "answer", title: "t", startLine: 1, endLine: 1, closer: 1, standsAlone: true, performer: null, callbackTo: null, tags: [] }];
  const end = (later: ReturnType<typeof w>[], spans = laugh) =>
    segmentsOf(sec, { sentences: linesOf([...closer, ...later]).sentences, spans, snap: true, label: "moment", prefix: "m", minSeconds: 0, maxSeconds: 0 }).segments[0]!.end;
  const next = [w("Next", 8, 8.4), w("one.", 8.4, 8.8)];
  it("runs through a short sentence said over the laugh, and half the pause after it", () =>
    expect(end([w("Okay", 3.5, 3.8), w("that", 3.8, 4.2), w("was", 4.2, 4.6), w("good.", 4.6, 5.3), ...next])).toBeCloseTo(5.3 + 0.15, 3));
  it("ends a long one in the widest pause after the laugh, never on a word", () =>
    expect(end([w("So", 3.6, 3.9), w("anyway", 3.9, 4.3), ...["the", "next", "thing", "is", "that", "we", "go"].map((t, i) => w(t, 4.8 + i * 0.3, 5.1 + i * 0.3)), w("home.", 6.9, 7.5), ...next])).toBeCloseTo(4.3 + 0.15, 3));
  it("keeps a laugh that comes back within a breath with it", () => expect(end(next, [...laugh, { start: 4.8, end: 6 }])).toBeCloseTo(7, 3));
  it("leaves a moment with no laugh as it was: a breath, never into the next sentence", () => {
    expect(end(next, [])).toBeCloseTo(3, 3);
    expect(end([w("Okay", 2.4, 2.8), w("good.", 2.8, 3.3), ...next], [])).toBeCloseTo(2.4, 3);
  });
});

/** Ticket 438: Whisper stretched a sentence's first word back over the pause before it, the pause split it off, and the cut began on the second word. */
describe("a section's start on a stretched first word (two-new-shows 438)", () => {
  const w = (text: string, start: number, end: number) => ({ text, start, end });
  // "Ich" is said just before 4.0, but heard from 1.2: the pause after it makes it a line of its own.
  const words = [w("Sehr", 0, 0.5), w("gut.", 0.5, 1), w("Ich", 1.2, 4), w("versuche", 5.1, 5.6), w("seit", 5.6, 5.9), w("einem", 5.9, 6.2), w("Jahr.", 6.2, 7)];
  const sec = (startLine: number, endLine: number) => ({ kind: "scene", title: "t", startLine, endLine, closer: endLine, standsAlone: true, performer: null, callbackTo: null, tags: [] });
  const cut = (sections: ReturnType<typeof sec>[], spans: { start: number; end: number }[] = [], list = words) =>
    segmentsOf(sections, { sentences: linesOf(list).sentences, spans, snap: true, label: "moment", prefix: "m", minSeconds: 0, maxSeconds: 0 }).segments.map((s: { start: number; end: number }) => [s.start, s.end]);
  it("starts 0.15 s before the first word is heard, not on the second", () => expect(cut([sec(3, 3)])[0]![0]).toBeCloseTo(4 - 0.6 - 0.15, 3));
  it("lets the section before keep its laugh up to there", () => expect(cut([sec(1, 1), sec(3, 3)], [{ start: 1.1, end: 3.5 }])[0]![1]).toBeCloseTo(3.25, 3));
  it("takes no line that ends a sentence, nor a long one", () => {
    const rest = words.slice(3);
    expect(cut([sec(2, 2)], [], [...words.slice(0, 2), ...rest])[0]![0]).toBeCloseTo(5.1 - 0.15, 3);
    expect(cut([sec(2, 2)], [], [w("und", 0, 0.2), w("dann", 0.2, 0.4), w("war", 0.4, 0.6), w("es", 0.6, 0.8), ...rest])[0]![0]).toBeCloseTo(5.1 - 0.15, 3);
  });
});
