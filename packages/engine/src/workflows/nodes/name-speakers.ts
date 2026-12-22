import type { BriefLabel, LinesAnswer, TracksBrief } from "../../tracks/tools";
import type { Inputs, Ref, RunContext } from "../nodes";
import type { StepDef } from "../nodes";

import { port, schema } from "./shared";

/**
 * The name-speakers node's own run (two-new-shows 425): the speakers its prep found are named from the words, and linked to the people
 * on stage by where each stands. One Claude call reads the transcript, a line per turn with its speaker id, and names each id from the
 * cast (whoever leads asks, and says "Ana, ..." before Ana answers), with how sure it is. Given who stands where, left to right (`places`),
 * the people the prep tracked longest, as many as are named, are taken left to right by their usual place across the picture, and each
 * named speaker is linked to that name's person. Both are written as the owner's names and links on the tracks (`edit_tracks`, as the
 * Tracks band writes a link by hand), one change Undo takes back, made by the run. A speaker or a person the owner (or an earlier run)
 * already named or linked is left as it is. With no cast or an empty prompt it passes the tracks through.
 */

export const NAME_PROMPT = `Below is a recording's transcript, a line per turn, each with who said it as a speakers module heard it: S1, S2 and on, "room" for the audience. The module may split one voice over several ids, and may hear two voices as one id.
Name each speaker id from the cast: read what each one says and what the others call them (whoever leads asks the questions and says "Ana, what do you think?" before Ana answers; someone on stage is named by what they are said to have done).
Cast: {cast}
For each id give the cast name it is, or null for the audience, someone not in the cast, or an id that mixes several voices about evenly; and how sure you are, 0 to 1 (under 0.5 when most of its lines could be someone else's).
{lines}
Answer JSON only: {"speakers": [{"id": "S1", "name": "Ana" or null, "confidence": 0.9, "why": "asks the questions, says 'Ben, ...' before Ben answers"}]}`;

export const NAME_ANSWER = {
  type: "object",
  properties: {
    speakers: {
      type: "array",
      items: {
        type: "object",
        properties: { id: { type: "string" }, name: { type: ["string", "null"] }, confidence: { type: "number" }, why: { type: "string" } },
        required: ["id", "name", "confidence", "why"],
        additionalProperties: false,
      },
    },
  },
  required: ["speakers"],
  additionalProperties: false,
};

/** A speaker named below this is left unnamed. */
export const SURE = 0.6;
/** The most transcript lines one call reads. ponytail: a longer recording is named from its first lines. */
const MOST_LINES = 3000;

const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const key = (name: string) => name.toLowerCase().replace(/\s+/g, " ").trim();
/** Whether two spellings name one person: the same, or one is the other's first name ("Omar" and "Omar Calder"). */
export const sameName = (a: string, b: string): boolean => {
  const [x, y] = [key(a), key(b)];
  return x !== "" && y !== "" && (x === y || x.startsWith(`${y} `) || y.startsWith(`${x} `));
};

/** Who stands where, as written: names left to right, split on commas. */
export const placesOf = (places: string): string[] =>
  places
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);

/**
 * The people standing in `places` (left to right): of a regions track's labels, the ones on stage longest, as many as there are places,
 * taken left to right by their usual place (`x`). Fewer people than places links none: the places can't be told apart.
 */
export function peopleByPlace(people: BriefLabel[], places: string[]): Map<string, string> {
  const placed = people.filter((p) => typeof p.x === "number" && (p.seconds ?? 0) > 0);
  if (places.length === 0 || placed.length < places.length) return new Map();
  const most = [...placed].sort((a, b) => (b.seconds ?? 0) - (a.seconds ?? 0) || a.id.localeCompare(b.id)).slice(0, places.length);
  most.sort((a, b) => a.x! - b.x!);
  return new Map(places.map((name, i) => [name, most[i]!.id]));
}

export interface Named {
  id: string;
  name: string | null;
  confidence: number;
  why: string;
}

/**
 * The edits that name and link: each sure speaker (at least `sure`) named, and linked to the person standing where its name does; each
 * person named for their place. A name is one label's on a track, so where several speakers are one person (a voice the module split),
 * the surest takes the name and the others the link alone. A speaker or a person already named or linked is left out (the owner's word,
 * or an earlier run's), and a name a label has already is given to none.
 */
export function namingEdits(named: Named[], speakers: BriefLabel[], people: BriefLabel[], byPlace: Map<string, string>, sure = SURE): { speakers: Record<string, { name?: string; link?: string }>; people: Record<string, { name: string }> } {
  const out = { speakers: {} as Record<string, { name?: string; link?: string }>, people: {} as Record<string, { name: string }> };
  const free = (l: BriefLabel | undefined) => !!l && l.name === null && l.link === null;
  const names = new Set(speakers.flatMap((l) => (l.name ? [key(l.name)] : [])));
  for (const n of [...named].sort((a, b) => b.confidence - a.confidence)) {
    if (!n.name || !(n.confidence >= sure) || !free(speakers.find((s) => s.id === n.id))) continue;
    const place = [...byPlace].find(([name]) => sameName(name, n.name!));
    const name = place?.[0] ?? n.name;
    const edit = { ...(names.has(key(name)) ? {} : { name }), ...(place ? { link: place[1] } : {}) };
    if (Object.keys(edit).length === 0) continue;
    names.add(key(name));
    out.speakers[n.id] = edit;
  }
  const taken = new Set(people.flatMap((l) => (l.name ? [key(l.name)] : [])));
  for (const [name, person] of byPlace) if (free(people.find((p) => p.id === person)) && !taken.has(key(name))) out.people[person] = { name };
  return out;
}

export async function run(inputs: Inputs, params: Record<string, unknown>, { call, ask }: RunContext): Promise<Inputs> {
  const tracks = ([] as Ref[]).concat(inputs.tracks ?? []);
  const recording = tracks[0]?.id;
  if (!recording) throw new Error("The node needs the recording's tracks.");
  const prompt = text(params.prompt);
  const cast = text(params.cast);
  if (!prompt || !cast) return { tracks };
  if (!ask) throw new Error("The node has a prompt and no agent is configured to answer it: set `agent` in the config, or empty the prompt to pass the tracks through.");
  const brief = (await call("recording_tracks", { recording })) as TracksBrief;
  const speakerTrack = brief.tracks.find((t) => t.kind === "segments" && /^speakers\b/.test(t.made));
  const regionTrack = brief.tracks.find((t) => t.kind === "regions");
  if (!speakerTrack) return { tracks };
  const lines: string[] = [];
  for (let from: number | undefined = 0; from !== undefined && lines.length < MOST_LINES; ) {
    const page = (await call("track_lines", { recording, from, limit: 400 })) as LinesAnswer;
    lines.push(...page.lines);
    from = page.truncated && page.next !== undefined && page.next > from ? page.next : undefined;
  }
  const answer = await ask(prompt.replace("{cast}", () => cast).replace("{lines}", () => lines.join("\n")), NAME_ANSWER);
  if (!answer.ok) throw new Error(`Claude's naming of the speakers failed: ${answer.error}`);
  const found = (answer.output as { speakers?: unknown } | null)?.speakers;
  if (!Array.isArray(found)) throw new Error("Claude's naming isn't a list of speakers.");
  const named: Named[] = found.map((s: Record<string, unknown>) => ({ id: String(s?.id), name: typeof s?.name === "string" && s.name.trim() ? s.name.trim() : null, confidence: Number(s?.confidence) || 0, why: String(s?.why ?? "") }));
  const places = placesOf(text(params.places));
  const byPlace = regionTrack ? peopleByPlace(regionTrack.labels, places) : new Map<string, string>();
  const edits = namingEdits(named, speakerTrack.labels, regionTrack?.labels ?? [], byPlace, typeof params.sure === "number" ? params.sure : SURE);
  const labels = {
    ...(Object.keys(edits.speakers).length ? { [speakerTrack.id]: edits.speakers } : {}),
    ...(regionTrack && Object.keys(edits.people).length ? { [regionTrack.id]: edits.people } : {}),
  };
  if (Object.keys(labels).length > 0) {
    const [folder, ...file] = recording.split("/");
    await call("edit_tracks", { folder, file: file.join("/"), labels });
  }
  // What it found, kept on the tracks it passes on: each speaker's name, how sure, why, and the person it was linked to.
  const speakers = named.map((n) => ({ ...n, ...(edits.speakers[n.id]?.link ? { person: edits.speakers[n.id]!.link } : {}), written: n.id in edits.speakers }));
  return { tracks: tracks.map((t) => ({ ...t, data: { ...t.data, speakers, places: Object.fromEntries(byPlace) } })) };
}

const nameSpeakers: StepDef = {
  id: "name-speakers",
  name: "Ask Claude: name the speakers",
  summary: "Names each voice and links it to the person on stage.",
  stage: "read",
  shows: "who",
  version: "1.0.0",
  about:
    "Names each voice and links it to the person on stage. Gives the voices the prep found their real names from what is said, where Who said decides each word by face and voice and prep's Speakers part only splits the sound into S1, S2. Claude names the speakers the prep found from the words (who asks, who is called by name before they answer) by the cast, each with how sure it is; given who stands where, left to right, it links each named speaker to the person standing there (the people tracked longest, by their usual place). Written as names and links on the recording's tracks, as the Tracks band links by hand: one change Undo takes back, and what was named or linked already stays. Follow speakers then frames the one talking. With no cast, or an empty prompt, the tracks pass through.",
  takes: [port("tracks", "tracks", "What the prep learned of the recording.")],
  makes: [port("tracks", "tracks", "The same tracks; `data.speakers` each speaker's name, how sure, why and the person linked.")],
  params: schema({
    prompt: { type: "string", default: NAME_PROMPT, description: "What Claude is told, with {cast} and {lines} (the transcript, a line per turn with its speaker id) filled in. Empty: no Claude, the tracks pass through." },
    cast: { type: "string", description: "Who is in the recording, by role, as \"lead: Ana; guests: Ben, Cleo\". Left out, the tracks pass through." },
    places: { type: "string", description: "Who stands where, left to right, as \"Ben, Ana, Cleo\" (names as in the cast). Left out, speakers are named and linked to nobody." },
    sure: { type: "number", minimum: 0, maximum: 1, default: SURE, description: "How sure Claude must be to name a speaker, 0 to 1." },
  }),
  lane: "agent",
  tool: null,
  // It writes the tracks: a replay from the cache would skip the write.
  cache: false,
  family: "analyse",
  args: () => ({}),
  outputs: () => {
    throw new Error('The node "name-speakers" runs itself: its outputs are what its run makes.');
  },
  run: run,
};

export default nameSpeakers;
