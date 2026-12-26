import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import type { DataRow, EventRule, RecipeSpec } from "@homestudio/contract";
import type { AudioClip, AudioTrack, Comment, CompositionDetail, CompositionShot, Mark, MomentSource, NarrationBrief, SceneAlternative, Script, ScriptMoment, ShotBrief } from "@homestudio/contract/api";
import { eventsByRules } from "@homestudio/contract/events";
import { leavesOf, placedLeaves } from "@homestudio/contract/scenes";
import { soundPlay } from "@homestudio/contract/sound";
import { briefOf } from "../brief";
import { analyseBeats, type BeatAnalysis, beatsOf } from "./beats";
import { columnsOf, shotFile } from "../shots";
import { list as commentsOf } from "./comments";
import { playingOf } from "./footage";
import type { CompositionFolders } from "./record";
import { shotMoments } from "./shot-moments";
import { narrationOf } from "./transcript";

/**
 * The Script (T3.1): a composition's moments in its own seconds, what was said, done and marked, scene
 * by scene, so an agent (and the owner) cuts and cues on them instead of guessing seconds.
 *
 * - A scene's moments are its shot's brief (`briefOf`): each action, in the words the producer's
 *   vocabulary gives it, each beat, each mark placed on what it's pinned to; and what its recipe knows
 *   of (`recipeMomentsOf`, T3.5): its data-track events and its timed settings, for a game's shot. They're kept in seconds of
 *   the footage (`FootageMoment`) and placed as `start + (second − head) / rate`, only while that falls
 *   inside the scene: a trim, a cut or a speed change that pushes one out leaves it out.
 * - The narration's sentences, from the voice tracks' words, and the open comments, as they are.
 * - A scene playing another composition shows that one's sentences and moments, shifted by where it plays.
 *
 * `scriptOf`, `footageMomentsOf` and `recipeMomentsOf` are pure; `footageOf` reads the shots' briefs, `readScript` all of it.
 */

/** A moment of a scene's footage before it's placed: `at` (and `end`) in seconds of the footage, `id` without its scene. */
export interface FootageMoment {
  id: string;
  kind: "action" | "beat" | "mark" | "step";
  at: number;
  end?: number;
  text: string;
  /** The ids of the lines it covers, when it was read from a take's lines (`linesOfRows`). */
  lines?: string[];
}

/** A scene as the Script places it: where it plays, from where in its footage and how fast, and what that footage holds. */
export interface ScriptScene {
  slot: string;
  start: number;
  seconds: number;
  head: number;
  rate: number;
  /** The shot its footage is, for `ref.shot`; null for a recording or a composition. */
  shot: string | null;
  moments: FootageMoment[];
  /** The Script of the composition it plays, when it plays one (HomeStudio#115). */
  nested?: Script | null;
  /** The scene slots from the top level down to this one, when it is inside a holding scene; `[slot]` when unsaid. */
  path?: string[];
}

const r3 = (n: number) => Math.round(n * 1000) / 1000;
/** Half a frame at 30 fps: a moment on a scene's edge is in it. */
const EDGE = 1 / 60;

/** Where a second of a scene's footage plays in the composition. */
export const placed = (s: Pick<ScriptScene, "start" | "head" | "rate">, second: number) => s.start + (second - s.head) / (s.rate || 1);

/**
 * Whether a second of the composition is inside the scene: from its start, a hair before allowed for rounding, up to
 * but not at its end. A moment on the scene's last edge is on the next scene's first frame, or was cut off with
 * what followed it: a cut through 5–8 s leaves the first piece ending at 5, and a beat at 5 went with the cut.
 */
const inside = (s: Pick<ScriptScene, "start" | "seconds">, at: number) => at >= s.start - EDGE && at < s.start + s.seconds - 1e-6;

/**
 * A shot's moments, from its brief: each action by its verb and who, the nth of those (`action:<do>:<who>#n`,
 * as a mark pins to it, so a refilm whose timing or words moved keeps the id; one with no verb or who by its
 * brief's own event), each beat by its event, each placed mark by its id.
 */
export function footageMomentsOf(brief: ShotBrief): FootageMoment[] {
  const counted = new Map<string, number>();
  const actions = brief.actions.map((a): FootageMoment => {
    const key = a.do || a.who ? `action:${a.do}:${a.who}` : null;
    let id = a.event;
    if (key) {
      const n = (counted.get(key) ?? 0) + 1;
      counted.set(key, n);
      id = `${key}#${n}`;
    }
    return { id, kind: "action", at: a.at, text: a.words };
  });
  const beats = brief.beats.map((b): FootageMoment => ({ id: b.event, kind: "beat", at: b.at, text: b.name }));
  const marks = brief.marks
    .filter((m) => m.from !== null)
    .map((m): FootageMoment => ({
      id: `mark:${m.id}`,
      kind: "mark",
      at: m.from!,
      ...(m.to !== null && m.to > m.from! ? { end: m.to } : {}),
      text: m.text.trim() || `${m.kind}${m.on ? ` on ${m.on}` : ""}`,
    }));
  return [...actions, ...beats, ...marks];
}

/** Closer together than this, the same kind of event to the same who is one moment: a burn's damage ticking up frame after frame is one hit. */
const DENSE = 0.25;
/** A timed setting this close to an event of its kind and who is that event, said once. */
const SAME = 0.1;

/** A data column's subject in words: `hotVictim` is "hot victim", a picture region `p2` is "player 2". */
const whoWords = (subject: string) => (/^p\d+$/.test(subject) ? `player ${subject.slice(1)}` : subject.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase());

/** The part of a column's name a rule's `*` doesn't stand for, in words: `*Right` reads `bruteRight` as "right". */
const restOf = (rule: EventRule) => {
  const star = rule.columns.indexOf("*");
  return star < 0 ? "" : whoWords(rule.columns.slice(star + 1));
};

/** One event in words, by its rule: "brute takes a hit (+0.5 damage)", "brute presses right", "bomber jumps", "player 1 leaves the picture". */
function eventWords(rule: EventRule, who: string, detail: string, times: number): string {
  if (rule.kind === "come-go") return detail;
  if (rule.when === "rises") return times > 1 ? `${who} takes ${times} ${rule.label}s` : `${who} takes a ${rule.label} (${detail})`;
  const said = rule.when === "on" ? `${rule.label}${rule.detail?.includes("{rest}") && restOf(rule) ? ` ${restOf(rule)}` : ""}` : detail || rule.label;
  return `${who} ${said}${times > 1 ? ` (${times} times)` : ""}`;
}

/** The rule whose `*` a parameter's name fits (`bruteRight` fits `*Right`), and who it names. */
function ruleNaming(rules: EventRule[], name: string): { rule: EventRule; subject: string } | null {
  for (const rule of rules) {
    const star = rule.columns.indexOf("*");
    if (star < 0 || rule.when !== "on") continue;
    const before = rule.columns.slice(0, star);
    const after = rule.columns.slice(star + 1);
    if (name.length > before.length + after.length && name.startsWith(before) && name.endsWith(after)) return { rule, subject: name.slice(before.length, name.length - after.length) };
  }
  return null;
}

/** More things than this only coming into the picture and leaving it, and they're said as one line per kind of thing. */
const BYSTANDERS = 3;

type Run = { rule: EventRule; subject: string; at: number; last: number; detail: string; frames: Set<number> };

/**
 * Things that only come and go (a board's shop cards sliding past: `card-stretch`, `card-swole-2`), when there
 * are more than a few, as one run per kind of thing, by the name before its first dash: "cards come and go:
 * stretch, swole, bulk", from the first to the last. A body that comes in and also hits or jumps keeps its own
 * lines, as do a few bystanders on their own and a kind with only one of it.
 */
function foldComings(runs: Run[]): Run[] {
  const coming = (r: Run) => r.rule.kind === "enter" || r.rule.kind === "exit";
  const busy = new Set(runs.filter((r) => !coming(r)).map((r) => r.subject));
  const bystanders = new Set(runs.filter((r) => coming(r) && !busy.has(r.subject)).map((r) => r.subject));
  if (bystanders.size <= BYSTANDERS) return runs;
  const groups = new Map<string, Run[]>();
  for (const r of runs) if (bystanders.has(r.subject)) groups.set(r.subject.split("-")[0]!, [...(groups.get(r.subject.split("-")[0]!) ?? []), r]);
  // A kind of thing with one of it (a body that only leaves) keeps its own lines; only a crowd of them folds.
  const crowds = [...groups].filter(([, rs]) => new Set(rs.map((r) => r.subject)).size > 1);
  const folding = new Set(crowds.flatMap(([, rs]) => rs.map((r) => r.subject)));
  const folded = crowds.map(([kind, rs]): Run => {
    const names = [...new Set(rs.map((r) => r.subject.slice(kind.length + 1).replace(/-\d+$/, "")).filter(Boolean))];
    const rule: EventRule = { ...rs[0]!.rule, kind: "come-go", when: "appears", label: "come and go" };
    return { rule, subject: kind, at: Math.min(...rs.map((r) => r.at)), last: Math.max(...rs.map((r) => r.last)), detail: `${kind}s come and go${names.length ? `: ${names.join(", ")}` : ""}`, frames: new Set([0]) };
  });
  return [...runs.filter((r) => !folding.has(r.subject)), ...folded].sort((a, b) => a.at - b.at);
}

/** A timed setting's seconds: a list (`[1.733]`), one number, or an older manifest's text (`4.0+12.0`). */
function secondsOf(value: unknown): number[] {
  const list = Array.isArray(value) ? value : typeof value === "string" ? value.split(/[+,\s]+/).filter((s) => s !== "").map(Number) : [value];
  return list.filter((v): v is number => typeof v === "number" && Number.isFinite(v)).sort((a, b) => a - b);
}

/**
 * A shot's moments its recipe knows of (T3.5), for footage whose brief has none (a game's shot):
 *
 * - Its data-track events, read by the recipe's declared rules (`eventsByRules`), as beats in words: who
 *   took a hit, pressed right, jumped, left the picture. Landings (`minor`) and words a web shot's frames say
 *   (`says`: its beats and actions, which its brief already has, and the camera) are left out. The same kind
 *   to the same who closer together than a quarter second is one moment, spanning them. Id `event:<kind>:<who>#n`.
 * - Its timed settings, as actions: each second of a `times` parameter, and a number with `role: moment`, by
 *   its title (else its short, else what its name says through the rule it fits: `bruteRight`, "brute presses
 *   right"). Id `setting:<param>#n`. One at the same instant as an event of its kind and who is left out.
 *
 * The nth counts its kind and who (or its parameter) in order, so a refilm that moves or rewords them keeps the ids.
 */
export function recipeMomentsOf(recipe: Pick<RecipeSpec, "events" | "parameters">, manifest: { parameters?: unknown; fps?: unknown }, rows: DataRow[]): FootageMoment[] {
  const fps = typeof manifest.fps === "number" && manifest.fps > 0 ? manifest.fps : 30;
  const rules = (recipe.events ?? []).filter((r) => !r.minor && r.when !== "says" && r.kind !== "camera");
  const columns = rows.length ? columnsOf(rows) : [];
  // One rule at a time, so each event's words come from the rule that found it (`*Right` and `*Left` are both a push).
  const found = rules.flatMap((rule, order) => eventsByRules([rule], rows, columns).map((e) => ({ rule, order, subject: e.subject, at: e.frame / fps, detail: e.detail })));
  found.sort((a, b) => a.at - b.at || a.order - b.order || a.subject.localeCompare(b.subject));
  const runs: Run[] = [];
  const open = new Map<string, (typeof runs)[number]>();
  for (const e of found) {
    const key = `${e.rule.kind}:${e.subject}`;
    const run = open.get(key);
    if (run && e.at - run.last < DENSE) {
      run.last = e.at;
      run.frames.add(e.at);
      continue;
    }
    const next = { rule: e.rule, subject: e.subject, at: e.at, last: e.at, detail: e.detail, frames: new Set([e.at]) };
    runs.push(next);
    open.set(key, next);
  }
  const counted = new Map<string, number>();
  const nth = (key: string) => {
    const n = (counted.get(key) ?? 0) + 1;
    counted.set(key, n);
    return n;
  };
  const events = foldComings(runs).map((r): FootageMoment & { who: string; of: string } => ({
    id: `event:${r.rule.kind}:${r.subject}#${nth(`event:${r.rule.kind}:${r.subject}`)}`,
    kind: "beat",
    at: r3(r.at),
    ...(r.last > r.at ? { end: r3(r.last) } : {}),
    text: eventWords(r.rule, whoWords(r.subject), r.detail, r.frames.size),
    who: r.subject,
    of: r.rule.kind,
  }));

  const values = (manifest.parameters ?? {}) as Record<string, unknown>;
  const settings: FootageMoment[] = [];
  for (const p of recipe.parameters ?? []) {
    const timed = p.type.kind === "times" || (p.type.kind === "number" && p.role === "moment");
    if (!timed) continue;
    const named = ruleNaming(rules, p.name);
    const text = p.title || p.short || (named ? eventWords(named.rule, whoWords(named.subject), "", 1) : whoWords(p.name));
    secondsOf(values[p.name]).forEach((at, i) => {
      if (named && events.some((e) => e.who === named.subject && e.of === named.rule.kind && Math.abs(e.at - at) <= SAME)) return;
      settings.push({ id: `setting:${p.name}#${i + 1}`, kind: "action", at: r3(at), text });
    });
  }
  return [...events.map(({ who: _who, of: _of, ...m }) => m), ...settings];
}

/**
 * What a music clip gives the Script, as moments of kind `beat` on the composition's clock (`slot` and `path`
 * are placed by `scriptOf`):
 *
 * - Analysed: each bar's downbeat inside the part of the file the clip plays, `bar <n>` by its number in the
 *   file (`<clip>:bar<n>`), and each section change, `section: louder` or `quieter` (`<clip>:section<k>`).
 * - Not yet, or none found in what it plays: where it starts and where it ends, by its track's label.
 */
export function musicMoments(clip: AudioClip, track: Pick<AudioTrack, "id" | "label">, analysis: BeatAnalysis | null): ScriptMoment[] {
  const source: MomentSource = { kind: "audio", track: track.id, clip: clip.id };
  const make = (id: string, at: number, text: string): ScriptMoment => ({ id, at: r3(at), kind: "beat", slot: "", path: [], source, text, ref: {} });
  const ends = () => [make(`${clip.id}:start`, clip.start, `${track.label} starts`), make(`${clip.id}:end`, clip.start + clip.duration, `${track.label} ends`)];
  if (!analysis) return ends();
  const { from, to, at: on } = soundPlay(clip);
  const bars = analysis.downbeats.flatMap((t, i) => (t >= from - 1e-6 && t < to - 1e-6 ? [make(`${clip.id}:bar${i + 1}`, on(t), `bar ${i + 1}`)] : []));
  const sections = analysis.sections.flatMap((s, i) => (s.time >= from - 1e-6 && s.time < to - 1e-6 ? [make(`${clip.id}:section${i + 1}`, on(s.time), `section: ${s.change}`)] : []));
  const found = [...bars, ...sections].sort((a, b) => a.at - b.at);
  return found.length ? found : ends();
}

/** The scene a second of the composition falls in: the one playing it, else the last one starting before it, else the first. */
function sceneAt(scenes: ScriptScene[], at: number): ScriptScene | undefined {
  const playing = scenes.find((s) => at >= s.start && at < s.start + s.seconds);
  if (playing) return playing;
  return scenes.filter((s) => s.start <= at).at(-1) ?? scenes[0];
}

/** Where a moment falls: its innermost scene's slot and the scenes from the top level down to it. */
function placeAt(scenes: ScriptScene[], at: number): { slot: string; path: string[] } {
  const s = sceneAt(scenes, at);
  return s ? { slot: s.slot, path: s.path ?? [s.slot] } : { slot: "", path: [] };
}

/** A footage moment's source by its kind: a mark is the owner's, the rest the scene's footage. */
const footageSource = (kind: FootageMoment["kind"] | ScriptMoment["kind"]): MomentSource => (kind === "mark" ? { kind: "mark" } : { kind: "footage" });

const ORDER: Record<ScriptMoment["kind"], number> = { sentence: 0, step: 1, action: 2, beat: 3, mark: 4, comment: 5 };

/**
 * The Script: every scene's moments placed, the sentences and the open comments, sorted by when they happen.
 * `tracks` name a voice's track by its own id; `music` is the moments of the music tracks' clips (`musicMoments`,
 * already on the composition's clock), taken into the sort as they are.
 */
export function scriptOf(input: { composition: string; seconds: number; scenes: ScriptScene[]; narration: NarrationBrief; comments: Comment[]; tracks?: AudioTrack[]; music?: ScriptMoment[] }): Script {
  const scenes = [...input.scenes].sort((a, b) => a.start - b.start);
  const moments: ScriptMoment[] = [];
  for (const s of scenes) {
    const own = s.moments.map((m) => ({ ...m, ref: { ...(s.shot ? { shot: s.shot } : {}), clipSecond: r3(m.at) }, source: footageSource(m.kind) }));
    // Another composition played here: its moments are in its own seconds, this scene's footage. Its comments stay its own.
    // Its voice and music are tracks of that composition, not of this one: here they are the scene's footage.
    const nested = (s.nested?.moments ?? []).filter((m) => m.kind !== "comment").map((m) => ({ ...m, source: m.source.kind === "audio" ? ({ kind: "footage" } as MomentSource) : m.source }));
    for (const m of [...own, ...nested]) {
      // A moment with a span that the scene's trimmed head cuts into still plays from the scene's start.
      const begins = placed(s, m.at);
      const ends = m.end !== undefined ? placed(s, m.end) : undefined;
      const at = begins < s.start && ends !== undefined && ends > s.start ? s.start : begins;
      if (!inside(s, at)) continue;
      const end = ends !== undefined ? Math.min(ends, s.start + s.seconds) : undefined;
      moments.push({ id: `${s.slot}/${m.id}`, at: r3(at), ...(end !== undefined && end > at ? { end: r3(end) } : {}), kind: m.kind, slot: s.slot, path: s.path ?? [s.slot], source: m.source, text: m.text, ref: m.ref, ...(m.lines ? { lines: m.lines } : {}) });
    }
  }
  for (const v of input.narration.voices) {
    for (const sentence of v.sentences) {
      const source: MomentSource = { kind: "audio", track: input.tracks?.find((t) => t.n === v.track)?.id ?? `track-a${v.track}`, clip: v.clip };
      moments.push({ id: sentence.words[0], at: r3(sentence.start), end: r3(sentence.end), kind: "sentence", ...placeAt(scenes, sentence.start), source, text: sentence.text, ref: { words: sentence.words } });
    }
  }
  for (const c of input.comments) {
    if (c.state !== "open") continue;
    moments.push({ id: c.id, at: r3(c.start), end: r3(c.end), kind: "comment", ...placeAt(scenes, c.start), source: { kind: "comment" }, text: c.words, ref: { comment: c.id } });
  }
  // Music belongs to no scene: each moment is placed in the scene it plays in.
  for (const m of input.music ?? []) moments.push({ ...m, ...placeAt(scenes, m.at) });
  moments.sort((a, b) => a.at - b.at || ORDER[a.kind] - ORDER[b.kind]);
  return { composition: input.composition, seconds: r3(input.seconds), moments };
}

/** A brought-in project's shot as its `.hyper/shots/<shot>.js` keeps it: its manifest and data rows. */
async function projectShot(io: CompositionFolders, name: string, shot: string): Promise<{ manifest: unknown; rows: unknown[] } | null> {
  const file = io.store.path(io.rel(name, `.hyper/shots/${shot}.js`));
  if (!existsSync(file)) return null;
  try {
    const text = await readFile(file, "utf8");
    const data = JSON.parse(text.slice(text.lastIndexOf("] = ") + 4).trim().replace(/;$/, "")) as { manifest?: unknown; rows?: unknown };
    return { manifest: data.manifest ?? null, rows: Array.isArray(data.rows) ? data.rows : [] };
  } catch {
    return null;
  }
}

const readJson = async (file: string | null): Promise<unknown> => (file ? readFile(file, "utf8").then((t) => JSON.parse(t) as unknown, () => null) : null);

/** A scene's footage as the Script finds its moments: the producer's shot it plays, or the library recording (the pieces a word cut leaves of a recording's scene are one footage, as pieces of a shot are), and its moments. */
export interface Footage {
  shot: string | null;
  recording?: string;
  moments: FootageMoment[];
}

/** A scene as footageOf reads it: any depth, holding scenes down to the leaves that play footage. */
export interface FootageScene extends Pick<CompositionShot, "slot" | "producer" | "shot" | "composition" | "recording" | "authored"> {
  scenes?: FootageScene[];
  alternatives?: SceneAlternative[];
  playing?: number;
}

/**
 * Each scene's footage moments, by slot, read from its shot's brief: the producer's shot it plays now
 * (`playing`, the newer film of its case once one went in), or a brought-in project's copy of it. A
 * recording, a composition, or a shot whose files are gone has none. A scene holding scenes plays no
 * footage: the leaves at any depth are read, each by its own slot, and a leaf that chose another of its
 * alternatives is read through the one that plays.
 */
export async function footageOf(
  io: CompositionFolders,
  name: string,
  detail: { shotsInOrder: FootageScene[]; source: CompositionDetail["source"] | undefined },
  playing: Map<string, string>,
): Promise<Map<string, Footage>> {
  const read = new Map<string, Promise<FootageMoment[]>>();
  // `kept`: the shot is the project's own copy (a brought-in project's, or one adopted from it).
  const momentsOf = (producer: string, shot: string, kept: boolean, slot: string) => {
    const key = `${kept ? "kept:" : ""}${producer}/${shot}@${slot}`;
    if (!read.has(key)) {
      read.set(
        key,
        (async () => {
          if (!kept) return shotMoments(io, producer, shot, io.recipeOf, { name, slot });
          const shotFiles = await projectShot(io, name, shot);
          if (!shotFiles) return [];
          const marks = await io.files.marks(producer, shot).catch(() => [] as Mark[]);
          const own = footageMomentsOf(briefOf({ producer, shot, manifest: shotFiles.manifest, rows: shotFiles.rows, marks }));
          // What its recipe knows of: its data-track events and timed settings, when its producer describes the recipe.
          const manifest = (shotFiles.manifest ?? {}) as { recipe?: unknown; parameters?: unknown; fps?: unknown };
          const recipe = await io.recipeOf(producer, manifest.recipe).catch(() => null);
          return recipe ? [...own, ...recipeMomentsOf(recipe, manifest, shotFiles.rows as DataRow[])] : own;
        })().catch(() => []),
      );
    }
    return read.get(key)!;
  };
  const out = new Map<string, Footage>();
  for (const { scene: s } of leavesOf(detail.shotsInOrder)) {
    const chosen = s.alternatives?.[s.playing ?? 0];
    const shot = s.composition || s.recording ? null : (chosen?.shot ?? playing.get(s.slot) ?? s.shot) || null;
    const producer = chosen?.producer ?? s.producer;
    out.set(s.slot, { shot, ...(s.recording ? { recording: s.recording } : {}), moments: shot && producer ? await momentsOf(producer, shot, !!detail.source || !!s.authored, s.slot) : [] });
  }
  return out;
}

/** How deep compositions inside compositions are read for the Script: nesting refuses cycles, this only bounds the work. */
const DEPTH = 4;

/** A composition's Script as it is now. */
export async function readScript(io: CompositionFolders, name: string, depth = 0): Promise<Script> {
  const detail = await io.read(name);
  const [narration, comments, playing] = await Promise.all([narrationOf(io, name, detail.audio), commentsOf(io, name, "open"), playingOf(io, name)]);
  const footage = await footageOf(io, name, detail, playing);
  const scenes: ScriptScene[] = [];
  // The leaves, at their absolute starts: a holding scene plays nothing of its own, and its scenes' lines carry its slot in their path.
  for (const s of placedLeaves(detail.shotsInOrder)) {
    const nested = s.composition && depth < DEPTH ? await readScript(io, s.composition, depth + 1).catch(() => null) : null;
    scenes.push({ slot: s.slot, path: [...(s.path ?? []), s.slot], start: s.start, seconds: s.seconds, head: s.head, rate: s.rate, shot: footage.get(s.slot)?.shot ?? null, moments: footage.get(s.slot)?.moments ?? [], ...(nested ? { nested } : {}) });
  }
  // Music: each clip on a track that isn't a voice, by its file's beats when they're kept, else its start and end
  // while they're found in the background (the page hears `beats` when they are).
  const music: ScriptMoment[] = [];
  const voices = new Set(detail.audio.tracks.filter((t) => t.voice).map((t) => t.n));
  const kept = new Map<string, BeatAnalysis | null>();
  for (const clip of detail.audio.clips.filter((c) => !voices.has(c.track))) {
    const track = detail.audio.tracks.find((t) => t.n === clip.track);
    if (!track) continue;
    if (!kept.has(clip.file)) {
      const analysis = await beatsOf(io, name, clip.file).catch(() => null);
      kept.set(clip.file, analysis);
      if (!analysis) void analyseBeats(io, name, clip.file).catch(() => null);
    }
    music.push(...musicMoments(clip, track, kept.get(clip.file) ?? null).filter((m) => m.at <= detail.seconds + 1e-6));
  }
  return scriptOf({ composition: name, seconds: detail.seconds, scenes, narration, comments: comments.comments, tracks: detail.audio.tracks, music });
}

/** A scene's timing as an anchor is placed on it: where it starts, how long, from where in its footage and how fast. */
export type SceneTime = Pick<ScriptScene, "slot" | "start" | "seconds" | "head" | "rate">;

/** Where a moment anchor lands (T3.3): seconds into a scene (`offset`, its frames included), the moment's words, and why not where it says. */
export interface MomentLanding {
  slot: string | null;
  offset: number | null;
  text: string | null;
  flag: "cut" | "missing" | null;
  /** When it happens, in seconds of the footage. */
  heard?: { start: number; end: number };
}

/**
 * The scenes' footage moments, as anchors hold to them (T3.3). A moment is found by its id in the scene
 * it names, or in another piece of that scene's footage a split or a cut left: wherever its footage plays,
 * it lands there, following the scene through every retime and trim. Trimmed off its scene's head, or cut
 * out from between two pieces of its shot, it holds at the join, flagged `cut`; past a scene's end with
 * nothing after it, it lands where it would play, so a scene's start held to it lets the scene before run on.
 */
export class Moments {
  constructor(private readonly bySlot: Map<string, Footage>) {}

  static async load(io: CompositionFolders, name: string, detail: Parameters<typeof footageOf>[2]): Promise<Moments> {
    return new Moments(await footageOf(io, name, detail, await playingOf(io, name)));
  }

  /** Where a moment, by its Script id (`<slot>/<event>`), at its start or end and `frames` after, lands on the scenes as they're timed now. */
  land(id: string, edge: "start" | "end", frames: number, scenes: SceneTime[]): MomentLanding {
    const cut = id.indexOf("/");
    const own = cut > 0 ? id.slice(0, cut) : "";
    const event = id.slice(cut + 1);
    const footageOfSlot = (slot: string) => {
      const f = this.bySlot.get(slot);
      return f?.shot ?? f?.recording ?? null;
    };
    const shot = footageOfSlot(own);
    const footage = (slot: string) => this.bySlot.get(slot)?.moments.find((m) => m.id === event);
    // The scene it names, then the other pieces of its footage a split or a cut left: scenes of the same shot playing apart from it (one playing it again isn't one).
    const home = scenes.find((s) => s.slot === own);
    const span = (s: SceneTime) => [s.head, s.head + s.seconds * (s.rate || 1)] as const;
    const apart = (s: SceneTime) => !home || span(s)[1] <= span(home)[0] + EDGE || span(s)[0] >= span(home)[1] - EDGE;
    const pieces = [...(home ? [home] : []), ...scenes.filter((s) => s !== home && shot !== null && footageOfSlot(s.slot) === shot && apart(s))];
    const m = pieces.map((s) => footage(s.slot)).find((x) => x !== undefined);
    if (!m) return { slot: null, offset: null, text: null, flag: "missing" };
    const second = edge === "end" ? (m.end ?? m.at) : m.at;
    const shift = frames / 30;
    const heard = { start: m.at, end: m.end ?? m.at };
    const into = (s: SceneTime) => (second - s.head) / (s.rate || 1);
    const plays = pieces.find((s) => into(s) >= -EDGE && into(s) <= s.seconds + EDGE);
    if (plays) return { slot: plays.slot, offset: r3(Math.max(0, Math.min(plays.seconds, into(plays))) + shift), text: m.text, flag: null, heard };
    if (!home) return { slot: null, offset: null, text: m.text, flag: "missing" };
    if (into(home) < 0) return { slot: home.slot, offset: r3(shift), text: m.text, flag: "cut", heard };
    if (pieces.some((s) => s !== home && s.head > second)) return { slot: home.slot, offset: r3(home.seconds + shift), text: m.text, flag: "cut", heard };
    return { slot: home.slot, offset: r3(into(home) + shift), text: m.text, flag: null, heard };
  }
}
