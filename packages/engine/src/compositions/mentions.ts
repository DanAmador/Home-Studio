import type { Comment, Mention, ResolvedMention, ScriptMoment, StudioSelection } from "@homestudio/contract/api";

/**
 * Mentions (HomeStudio#114): what the owner picked and pointed Claude at, resolved against the
 * composition to what each names, so Claude acts on exactly that: a scene's slot, times and shot, a cue's
 * element, a run of words with their text and times, a clip, a track, a comment's words, a box with the
 * scene and cues under it, a moment of the Script, an element of a scene's file by its `#id`. Pure: the timeline as `timelineOf` reads it, the comments and the Script's moments in, the answer out.
 */

/** The part of `timelineOf`'s answer that mentions are resolved from. */
export interface MentionTimeline {
  composition: string;
  width: number;
  height: number;
  scenes: MentionScene[];
  audio: {
    tracks: {
      n: number;
      label: string;
      volume: number;
      muted: boolean;
      solo: boolean;
      hidden: boolean;
      voice: boolean;
      duck: boolean;
      clips: { id: string; file: string; start: number; end: number; duration: number; mediaStart: number; volume: number; fadeIn: number; fadeOut: number; ducked: boolean; wordsOf: string }[];
    }[];
  };
  voices: { clip: string; start: number; end: number; words: { id: string; text: string; start: number; end: number }[] }[];
}

/** A scene as the timeline lists it: a holding scene's scenes nest, in seconds of the composition, and its cues and camera are its leaves'. */
export interface MentionScene {
  slot: string;
  producer: string;
  shot: string;
  title: string | null;
  start: number;
  end: number;
  seconds: number;
  head: number;
  rate: number;
  hold?: number;
  /** The holding scenes it is inside, outermost first; absent at the top level. */
  path?: string[];
  /** The scenes a holding scene holds, in order. */
  scenes?: MentionScene[];
  cues: { id: string; kind: string; start: number; end: number; text: string | null; target?: string; trimmedOut?: boolean }[];
  camera: { id: string; at: number; t: number; do?: unknown; who?: string | null; size?: unknown }[];
  /** The elements of its own file by id, a brought-in, authored or scene recipe's scene's (`#round1-t7`). */
  elements?: SceneElementAt[];
}

/** Every scene of the timeline at any depth, a holding scene before its scenes. */
export const everyScene = (scenes: readonly MentionScene[]): MentionScene[] => scenes.flatMap((s) => [s, ...(s.scenes ? everyScene(s.scenes) : [])]);
/** The scenes that play footage: those that hold none, in play order. */
const leafScenes = (scenes: readonly MentionScene[]): MentionScene[] => scenes.flatMap((s) => (s.scenes?.length ? leafScenes(s.scenes) : [s]));

/** A scene's element by id as the timeline lists it, in seconds of the composition. */
export interface SceneElementAt {
  /** Its id; an element without one is named by its `path` from its scene's root instead (`div[1]/div[3]`). */
  id?: string;
  path?: string;
  tag: string;
  start: number;
  end: number;
  text: string | null;
}

/** Where a scene's source is written by its project's own generator (`score/build.py`'s `round1`), by slot. */
export type SceneSources = ReadonlyMap<string, { file: string; line: number; function: string }>;

const r3 = (n: number) => Math.round(n * 1000) / 1000;
/** A time in a chip's label: one decimal at most, none for a whole second. */
const t = (n: number) => `${Math.round(n * 10) / 10}`;

/** The scene playing at a time: the innermost, which is the one that plays footage. */
const sceneAt = (timeline: MentionTimeline, time: number) => leafScenes(timeline.scenes).find((s) => time >= s.start && time < s.end);

/** The mentions a studio's picks make, one for each pick and one run for all the words (HomeStudio#114): what `mention` resolves when it isn't given any. */
export function mentionsOfSelection(selection: StudioSelection): Mention[] {
  return [
    ...selection.scenes.map((slot): Mention => ({ kind: "scene", slot })),
    ...selection.cues.map(({ slot, id }): Mention => ({ kind: "cue", slot, id })),
    ...selection.camera.map(({ slot, id }): Mention => ({ kind: "camera", slot, id })),
    ...(selection.words.length ? [{ kind: "words", words: selection.words } as Mention] : []),
    ...selection.audioClips.map((id): Mention => ({ kind: "audioClip", id })),
    ...selection.tracks.map((n): Mention => ({ kind: "track", n })),
    ...selection.comments.map((id): Mention => ({ kind: "comment", id })),
    ...(selection.range ? [{ kind: "range", start: selection.range.start, end: selection.range.end } as Mention] : []),
    ...(selection.elements ?? []).map(({ slot, id, path, time }): Mention => ({ kind: "element", slot, ...(id ? { id } : { path }), time })),
  ];
}

/** The scenes holding the element named by its `id`, or by its `path` (in scene `slot` when said), and it in each. */
export function elementsNamed(timeline: MentionTimeline, named: { id?: string; path?: string }, slot?: string) {
  const is = (e: SceneElementAt) => (named.id ? e.id === named.id : !!named.path && e.path === named.path);
  return everyScene(timeline.scenes).flatMap((s) => (slot && s.slot !== slot ? [] : (s.elements ?? []).filter(is).map((element) => ({ scene: s, element }))));
}

function resolveOne(timeline: MentionTimeline, comments: Comment[], moments: ScriptMoment[], sources: SceneSources, m: Mention): ResolvedMention {
  const missing = (label: string, note: string): ResolvedMention => ({ label, kind: m.kind, found: false, note });
  const named = (label: string) => m.label || label;
  switch (m.kind) {
    case "scene": {
      const s = everyScene(timeline.scenes).find((x) => x.slot === m.slot);
      if (!s) return missing(named(`@${m.slot}`), `There is no scene "${m.slot}" in this composition now.`);
      const { camera, scenes: inside, ...rest } = s;
      return { label: named(`@${s.slot} ${t(s.start)}–${t(s.end)} s`), kind: "scene", found: true, ...rest, ...(inside ? { scenes: inside.map((k) => k.slot) } : {}), camera: camera.map((k) => k.id) };
    }
    case "cue":
    case "camera": {
      const s = everyScene(timeline.scenes).find((x) => x.slot === m.slot);
      const found = m.kind === "cue" ? s?.cues.find((c) => c.id === m.id) : s?.camera.find((k) => k.id === m.id);
      const label = named(`@${m.id} in ${m.slot}`);
      if (!s || !found) return missing(label, `There is no ${m.kind === "cue" ? "cue" : "camera key"} "${m.id}" in scene "${m.slot}" now.`);
      return { label, kind: m.kind, found: true, slot: s.slot, sceneStart: s.start, sceneEnd: s.end, ...(m.kind === "cue" ? { cue: found } : { key: found }) };
    }
    case "words": {
      const all = timeline.voices.flatMap((v) => v.words.map((w) => ({ ...w, clip: v.clip })));
      const got = m.words.map((id) => all.find((w) => w.id === id)).filter((w): w is NonNullable<typeof w> => !!w);
      const gone = m.words.filter((id) => !all.some((w) => w.id === id));
      const text = got.map((w) => w.text).join(" ");
      const label = named(`@words "${text || m.words.join(" ")}"`);
      if (got.length === 0) return missing(label, `None of the words (${m.words.join(", ")}) are in a voice now.`);
      const start = Math.min(...got.map((w) => w.start));
      const end = Math.max(...got.map((w) => w.end));
      return {
        label,
        kind: "words",
        found: true,
        clip: got[0]!.clip,
        text,
        start: r3(start),
        end: r3(end),
        scene: sceneAt(timeline, start)?.slot ?? null,
        words: got.map(({ id, text: tx, start: s, end: e }) => ({ id, text: tx, start: s, end: e })),
        ...(gone.length ? { note: `Not in the voice now: ${gone.join(", ")}.` } : {}),
      };
    }
    case "audioClip": {
      const track = timeline.audio.tracks.find((x) => x.clips.some((c) => c.id === m.id));
      const index = track ? track.clips.findIndex((c) => c.id === m.id) : -1;
      if (!track || index < 0) return missing(named(`@${m.id}`), `There is no audio clip "${m.id}" now.`);
      return { label: named(`@${track.label} clip ${index + 1}`), kind: "audioClip", found: true, track: track.n, trackLabel: track.label, ...track.clips[index]! };
    }
    case "track": {
      const track = timeline.audio.tracks.find((x) => x.n === m.n);
      if (!track) return missing(named(`@A${m.n}`), `There is no audio track ${m.n} now.`);
      const { clips, label, ...rest } = track;
      return { label: named(`@${label}`), kind: "track", found: true, ...rest, clips: clips.map((c) => c.id) };
    }
    case "comment": {
      const c = comments.find((x) => x.id === m.id);
      const label = named(`@comment ${m.id}`);
      if (!c) return missing(label, `There is no comment "${m.id}" now.`);
      // A pinned element of a scene's file is given as it is now: its times and words.
      const pinned = c.element ? elementsNamed(timeline, c.element, c.element.slot)[0]?.element : undefined;
      return { label, kind: "comment", found: true, id: c.id, start: c.start, end: c.end, words: c.words, who: c.who, state: c.state, ...(c.box ? { box: c.box } : {}), ...(c.element ? { element: { ...c.element, ...pinned } } : {}), thread: c.thread.map((a) => ({ who: a.who, words: a.words })) };
    }
    case "box": {
      const scene = sceneAt(timeline, m.time);
      const cues = scene ? scene.cues.filter((c) => c.start <= m.time && m.time < c.end).map((c) => c.id) : [];
      const { width: W, height: H } = timeline;
      return {
        label: named(`@box at ${t(m.time)} s`),
        kind: "box",
        found: true,
        time: m.time,
        box: { x: m.x, y: m.y, w: m.w, h: m.h },
        px: { x: Math.round(m.x * W), y: Math.round(m.y * H), w: Math.round(m.w * W), h: Math.round(m.h * H) },
        scene: scene?.slot ?? null,
        cues,
      };
    }
    case "range": {
      const label = named(`@range ${t(m.start)}–${t(m.end)} s`);
      if (!(m.end > m.start)) return missing(label, "A range runs from a moment to a later one.");
      const over = (a: number, b: number) => a < m.end && b > m.start;
      const scenes = leafScenes(timeline.scenes)
        .filter((s) => over(s.start, s.end))
        .map((s) => {
          const from = Math.max(m.start, s.start) - s.start;
          const to = Math.min(m.end, s.end) - s.start;
          return {
            slot: s.slot,
            ...(s.path ? { path: s.path } : {}),
            start: s.start,
            end: s.end,
            whole: from <= 1e-6 && to >= s.seconds - 1e-6,
            /** The part of the scene the range covers, in seconds of the scene and of its footage. */
            inScene: { start: r3(from), end: r3(to) },
            footage: { start: r3(s.head + from * s.rate), end: r3(s.head + to * s.rate) },
            cues: s.cues.filter((c) => !c.trimmedOut && over(c.start, c.end)).map((c) => ({ id: c.id, kind: c.kind, start: c.start, end: c.end, ...(c.text ? { text: c.text } : {}) })),
            camera: s.camera.filter((k) => k.at >= m.start && k.at < m.end).map((k) => k.id),
          };
        });
      if (scenes.length === 0) return missing(label, `The composition ends before ${t(m.start)} s.`);
      const words = timeline.voices.flatMap((v) => v.words.filter((w) => over(w.start, w.end)).map((w) => ({ id: w.id, text: w.text, start: w.start, end: w.end })));
      const clips = timeline.audio.tracks.flatMap((tr) => tr.clips.filter((c) => over(c.start, c.end)).map((c) => ({ id: c.id, track: tr.n, start: c.start, end: c.end })));
      return {
        label,
        kind: "range",
        found: true,
        start: r3(m.start),
        end: r3(m.end),
        seconds: r3(m.end - m.start),
        scenes,
        ...(words.length ? { text: words.map((w) => w.text).join(" "), words } : {}),
        ...(clips.length ? { audioClips: clips } : {}),
      };
    }
    case "element": {
      if (!m.id && !(m.path && m.slot)) return missing(named("@element"), "Name an element by its `id`, or by its `path` from the root of scene `slot`.");
      const got = elementsNamed(timeline, m, m.slot);
      const label = named(m.id ? `#${m.id}` : `@${m.slot} ${m.path}`);
      if (got.length === 0)
        return missing(label, m.id ? `There is no element "#${m.id}" in ${m.slot ? `scene "${m.slot}"` : "any scene"} now: \`timeline\` lists each scene's \`elements\`.` : `Nothing is at "${m.path}" in scene "${m.slot}"'s file now.`);
      const [{ scene, element }] = got as [(typeof got)[number]];
      const source = sources.get(scene.slot);
      return {
        label,
        kind: "element",
        found: true,
        slot: scene.slot,
        sceneStart: scene.start,
        sceneEnd: scene.end,
        element,
        // Seconds of its scene, as its file's timeline places it.
        inScene: { start: r3(element.start - scene.start), end: r3(element.end - scene.start) },
        ...(source ? { source } : {}),
        ...(m.time !== undefined ? { time: r3(m.time) } : {}),
        ...(got.length > 1 ? { note: `"#${m.id}" is also in ${got.slice(1).map((g) => g.scene.slot).join(", ")}: give \`slot\` for one of those.` } : {}),
      };
    }
    case "moment": {
      const found = moments.find((x) => x.id === m.id);
      const label = named(found ? `@${found.text.length > 40 ? `${found.text.slice(0, 39)}…` : found.text} ${t(found.at)} s` : `@moment ${m.id}`);
      if (!found) return missing(label, `There is no moment "${m.id}" in the Script now: \`script\` lists them.`);
      const { kind: what, ...rest } = found;
      return { label, kind: "moment", found: true, what, ...rest };
    }
  }
}

/** Each mention resolved to what it names in this composition, in the order given. One that names nothing now says so (`found` false, and why). */
export function resolveMentions(timeline: MentionTimeline, comments: Comment[], mentions: Mention[], moments: ScriptMoment[] = [], sources: SceneSources = new Map()): ResolvedMention[] {
  return mentions.map((m) => resolveOne(timeline, comments, moments, sources, m));
}

/** The prompt's block for a turn's mentions: the owner's `@labels` and what each names, compactly. Empty without any. */
export function mentionsText(resolved: ResolvedMention[]): string {
  if (resolved.length === 0) return "";
  return [
    "Each mention below is something the owner picked in the studio and pointed you at; the `@labels` in the message mean these. They name exactly what is meant: act on them, by their ids, slots and times as given, and on nothing else unless the message says so.",
    ...resolved.map(({ label, kind, found, ...rest }) => `- ${label} (${kind}): ${JSON.stringify(found ? rest : { found, ...rest })}`),
  ].join("\n");
}
