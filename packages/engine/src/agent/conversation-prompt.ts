import type { CompositionDetail, CompositionShot, CueElement, ResolvedMention, Script, ScriptMoment, ViewContext } from "@homestudio/contract/api";
import { placedLeaves, sceneOf } from "@homestudio/contract/scenes";
import { HYPERFRAMES_NPX } from "../compositions/check";
import { mentionsText } from "../compositions/mentions";

/**
 * What Claude is told in a composition's conversation (issue #51). The first turn is given the
 * timeline as the page shows it, the files, and HomeStudio's MCP tools, so it can start on what the
 * owner asked without exploring; every turn is told where the playhead is and what is picked.
 */

/** HomeStudio's composition tools on `/mcp/compose`, as the first turn names them. */
const READ_TOOLS =
  "`script` reads the Script: the video's moments in seconds of the composition, scene by scene (the narration's sentences, each action in words, beats, marks, open comments), each with an id that `set_anchor` and `mention` take; `timeline` reads the whole cut as the studio shows it (scenes with head, speed and holds, cues, camera keys, audio tracks and clips with fades, gain, mute, solo, voice and duck, words, captions, anchors with their flags); `studio_state` says what the owner has open now, the playhead and what's picked (\"this clip\", \"here\", \"these words\"); `mention` resolves mentions (or, with `picked: true`, what is picked) to what they name; `composition` reads this composition again (what it is for, its language, its shots with their clip copy and cues; without a name it lists the compositions); `shot_brief` tells what a filmed shot did, in words: each action on its frame with the region it acted on, its beats, its regions and the marks people pinned; `narration_brief` gives the voice's words in seconds of the composition, its sentences and pauses; `shots` (with a shot's `id`) shows what a filmed shot recorded (its data track, and the regions a zoom can follow)";
const WRITE_TOOLS = "`add_shots`, `remove_shot` and `set_cue` add shots and cues (`caption_actions` captions every action of a scene's footage at once; `remove_cue_element` takes any cue out; `delete_items` deletes several scenes, sounds and cues as one change; `set_scene_order` moves a scene) and keep the files consistent; `set_clip_copy` sets a scene's own clip title and what it shows over its shot's; `set_camera` sets a scene's camera track (frame a region at a shot size, or wide, each holding until the next), never over a camera action the shot filmed; `set_anchor` holds a scene's start, a cue's start or end or a camera keyframe to a moment of the Script (`moment: <id>`) or a word of the narration, so it moves when they do; `add_recipe_scene` puts a recipe in as a new scene and films it, so use it only when the owner asks for a new scene; " +
  "`trim_scene_head`, `set_scene_speed`, `split_scene`, `set_scene_order` and `set_scene_length` retime a scene and `edit_cue_element` retimes a cue; `cut_range` takes a range of the timeline out, picture and sound, and closes up after it, as one change (the range the owner marked with I and O is `studio_state`'s `selection.range` and comes as an `@range` mention: \"cut this\", \"tighten this bit\"); `library` lists the owner's recordings (his own footage, in folders) and `add_recording` puts one on the cut as a scene by reference, with its voice on a voice track (what the prep learned of a recording, its words, sounds, speakers and bits, are its tracks: `recording_tracks` lists them and says how far the prep is, `track_query` finds moments in them, `track_lines` reads the words as lines headed by their ids (`<w12-w19>`), which `cut_words` takes as `from` and `to`, and `cut_bits` makes a new composition of its bits as one change Undo takes back whole); `add_composition_scene` puts another composition in as a scene that plays it by reference (what plays inside it is edited in that composition itself, and `studio_state`'s `target` and `path` say when the owner is editing one from inside another); `add_audio_file` (a file on this machine), `add_audio_clip`, `edit_audio_clip` (move, trim, fades, gain), `remove_audio_clip`, `split_sound`, `link_sound` and `unlink_sound` (whether a sound moves and goes with its scene) and `edit_audio_track` (mute, solo, voice, duck) edit the sound; " +
  "`edit_word` corrects or retimes a word, `cut_words` cuts words out of the voice, `edit_captions` hides, rewrites or breaks the captions at a word; `add_format` and `set_framing` re-cut it for another shape; " +
  "`film` and `refilm` film footage the edit needs (only when the owner wants it), `render` renders it to check; `undo` takes back the last change";
/** Comments (HomeStudio#113, D-2): what the owner pinned to the cut, and how to work through them. Comments are for the owner, not a log. */
const COMMENT_TOOLS =
  "`comments` lists what the owner pinned to the cut as needing change (a span of it in seconds, maybe a box on the picture or one cue; `state: open` for what is left): " +
  "when asked to work through them, make each edit with `answers: <comment id>` on the edit tool, then `resolve_comment`, and `answer_comment` only when there's something to say beyond the edit itself; " +
  "`add_comment` only to ask the owner a question the Script, the timeline and `studio_state` can't answer, or to flag something you were asked to do but won't or can't, never to record an edit";
/** The comments policy (D-2, T4.5), as a rule of how to work. */
export const COMMENT_RULE =
  "- Comments are for the owner, not a log: your edits already show in the drawer as changes, so never write a comment to say what you did. Write one only to ask what the Script, the timeline and `studio_state` can't tell you, or to flag something you were asked to do and won't or can't.";

/** Designed cards (T6): a scene recipe or an authored scene, each write a change the drawer shows, never a file written by hand. */
export const CARD_RULE =
  "- A designed card (a title, a chapter card) is a scene recipe when it's reused (a recipe of the `scenes` producer, put in with `add_recipe_scene`, its words its variables through `set_scene_variables`) or an authored scene when it's one-off (`add_authored_scene`, then `read_scene_html` and `edit_scene_html`), never HTML written by hand into the store's files.";

/** The tools that work on any composition, a brought-in one too. */
const ANY_TOOLS =
  "`edit_cue_element` and `remove_cue_element` change any cue by its own properties (its data-* attributes, its timing, the words of its parts), whatever its kind; " +
  "`set_scene_variables` sets a scene's HyperFrames variables, which are its case's settings (a changed value is an edit the owner films from the page with Film again)";

/** Mentions (HomeStudio#114): what the owner pointed at in the drawer, put into the turn. */
const MENTION_RULE =
  "- The owner points at things with mentions (`@twins 4–14 s`, `@words \"then we\"`, `@A2 clip 1`, `@comment c3`): each message may carry some, listed under \"What the owner mentions\" with what each names (slots, cue and clip ids, word ids, times). They name exactly what the owner means: make each edit on the mentioned thing by those ids and times, never on a look-alike. A mention that names nothing now (`found: false`) is one to ask about.";

const s = (n: number) => `${Math.round(n * 100) / 100}`;

function cueLine(cue: CueElement): string {
  const text = cue.words.map((w) => w.text).filter(Boolean).join(" / ") || cue.props.label || "";
  const words = text ? ` "${text.replaceAll("\n", " ")}"` : "";
  const target = cue.props.target ? `, following ${cue.props.target}` : "";
  const bound = cue.props["var-text"] ? `, showing variable ${cue.props["var-text"]}` : "";
  // A format's own values (`crop-9x16`), by format: where that shape plays it differently.
  const own = new Map<string, string[]>();
  for (const prop of Object.keys(cue.props)) {
    const m = /^(.+)-(\d+x\d+)$/.exec(prop);
    if (m) own.set(m[2]!, [...(own.get(m[2]!) ?? []), m[1]!]);
  }
  const formats = [...own].map(([format, props]) => `; its own ${props.join(" and ")} in ${format}`).join("");
  return `  - cue ${cue.id}: ${cue.kind} ${s(cue.start)}–${s(cue.start + cue.duration)} s of the scene${words}${target}${bound}${formats}`;
}

/** A scene's variables and its values, in a line, once its case's settings are linked. */
function variablesLine(shot: CompositionShot): string[] {
  if (shot.variables.length === 0) return [];
  const values = shot.variables.map((v) => `${v.id}=${JSON.stringify(shot.values[v.id] ?? v.default)}`).join(", ");
  return [`  - variables (its case's settings): ${values}`];
}

function sceneLine(shot: CompositionShot, files: ReadonlySet<string>): string {
  const file = `compositions/${shot.slot}.html`;
  const where = files.has(file) ? `, in ${file}` : "";
  const copy = [shot.copy?.title && `"${shot.copy.title}"`, shot.copy?.about].filter(Boolean).join(", showing ");
  const inside = shot.path?.length ? ` (inside ${shot.path.join(" › ")})` : "";
  return `- ${shot.slot}${inside}: ${s(shot.start)}–${s(shot.start + shot.seconds)} s, ${shot.producer} shot ${shot.shot}${where}${copy ? `; its clip: ${copy}` : ""}`;
}

/** What the video is for, its language and its meta, as the owner said them (HomeStudio#83). */
export function aboutText(detail: CompositionDetail): string[] {
  const meta = Object.entries(detail.meta ?? {}).map(([k, v]) => `${k}: ${v}`);
  return [
    `"${detail.title ?? detail.name}" is for: ${detail.about?.trim() || "(not said yet; ask the owner if it matters)"}`,
    `Its words are in ${detail.language ?? "en"}: write its captions and cards in it.`,
    ...(meta.length ? [`Its meta: ${meta.join("; ")}.`] : []),
  ];
}

/** The timeline as the page draws it: scenes end to end, each with its cues, then the footage that's missing. */
export function timelineText(detail: CompositionDetail, files: ReadonlySet<string>): string {
  const scenes = placedLeaves(detail.shotsInOrder).flatMap((shot) => [sceneLine(shot, files), ...variablesLine(shot), ...[...shot.elements].sort((a, b) => a.start - b.start).map(cueLine)]);
  const missing = detail.footage.filter((f) => !f.present);
  const footage = missing.length
    ? `Footage: ${detail.footage.length - missing.length} of ${detail.footage.length} shots are in the folder; missing: ${missing.map((f) => f.shot + (f.case ? ` (case ${f.case.experiment}/${f.case.case})` : " (no case)")).join(", ")}.`
    : `Footage: all ${detail.footage.length} shots are in the folder.`;
  return [
    `Scenes, end to end (seconds of the composition):`,
    ...(scenes.length ? scenes : ["- none yet"]),
    "A cue's times are seconds of its scene: add the scene's start for the composition's time.",
    footage,
  ].join("\n");
}

/** How many of the Script's moments a prompt lists before it says how many more `script` gives. */
export const SCRIPT_LINES = 120;

/** A moment's mark in the Script's lines: a sentence is in quotes, the rest by a sign. */
const SIGN: Record<ScriptMoment["kind"], string> = { sentence: "", step: "▸", action: "◆", beat: "◇", mark: "⚑", comment: "✎" };

const clipped = (text: string, n = 100) => {
  const one = text.replaceAll("\n", " ").trim();
  return one.length > n ? `${one.slice(0, n - 1)}…` : one;
};

function momentLine(m: ScriptMoment): string {
  const at = m.end !== undefined && m.end > m.at ? `${s(m.at)}–${s(m.end)}` : s(m.at);
  const what = m.kind === "sentence" ? `"${clipped(m.text)}"` : `${SIGN[m.kind]} ${clipped(m.text) || m.kind}`;
  return `  ${at} ${what}  [${m.id}]`;
}

/** A run of a scene's moments a prompt shows as one line: beats, actions or marks whose words differ only in a number at their end ("step-planned: 1", "step-planned: 2", …). */
const stem = (m: ScriptMoment) => (m.kind === "sentence" || m.kind === "comment" ? null : `${m.slot}|${m.kind}|${m.text.trim().replace(/\d+(\.\d+)?$/, "#")}`);
/** Runs shorter than this stay a line each. */
const RUN = 4;

/** The Script's moments as lines: each its own, but a run of like ones folded into one, its first and last id in brackets. */
function scriptLines(moments: ScriptMoment[]): { slot: string; line: string; count: number }[] {
  const out: { slot: string; line: string; count: number }[] = [];
  for (let i = 0; i < moments.length; ) {
    const m = moments[i]!;
    const key = stem(m);
    let j = i + 1;
    while (key && j < moments.length && stem(moments[j]!) === key) j++;
    if (j - i >= RUN) {
      const last = moments[j - 1]!;
      out.push({ slot: m.slot, count: j - i, line: `  ${s(m.at)}–${s(last.end ?? last.at)} ${SIGN[m.kind]} ${j - i}×, ${clipped(m.text, 40)} to ${clipped(last.text, 40)}  [${m.id} … ${last.id}]` });
    } else for (let k = i; k < j; k++) out.push({ slot: moments[k]!.slot, line: momentLine(moments[k]!), count: 1 });
    i = j;
  }
  return out;
}

/**
 * The Script (T3.1) in a prompt (T3.4): one line per moment, in seconds of the composition, grouped by
 * the scene it falls in (a run of like beats or actions folded into one), at most `cap` lines; past that,
 * how many more moments and that `script` gives them all.
 */
export function scriptText(script: Script, cap = SCRIPT_LINES): string {
  if (script.moments.length === 0) return "No moments yet: no filmed shot here has a brief, nothing is narrated and no comment is open. `script` reads it again once there are.";
  const all = scriptLines(script.moments);
  const shown = all.slice(0, cap);
  const lines = ['Its moments, in seconds of the composition: "a sentence" of the narration, ◆ an action, ◇ a beat, ⚑ a mark, ✎ an open comment; each one\'s id in brackets (a run of like ones is one line, "4× …", its first and last id).'];
  let slot: string | null = null;
  for (const l of shown) {
    if (l.slot !== slot) lines.push(`- scene ${(slot = l.slot) || "(none)"}`);
    lines.push(l.line);
  }
  const rest = all.slice(cap).reduce((n, l) => n + l.count, 0);
  if (rest > 0) lines.push(`… and ${rest} more, to ${s(script.moments.at(-1)!.at)} s: \`script\` gives them all.`);
  return lines.join("\n");
}

/** How to cut (T3.4): on the Script's moments, not on guessed seconds. */
export const HOW_TO_CUT = [
  "- Cut and cue on the Script's moments, not on guessed seconds: a scene's start, a cut range's edges, a zoom's or a caption's start each go on a moment (or in the pause between two).",
  '- When the owner says "this bit", "the graph part" or "when I click export", find that moment in the Script by its words and cut there.',
  "- Hold what you place to it, so it survives a retime: `set_anchor` with `moment: <id>` (or `word`, for the narration) for a scene's start, a cue's start or end, a camera key.",
  "- After a trim, a cut or a speed change the moments move: read `script` again before the next cut.",
];

/** A later turn's reminder (T3.4): the Script it was given may be stale. */
export const SCRIPT_AGAIN = "The Script may have changed since your last turn: read `script` again before cutting.";

/** Where the owner is on the page, in the timeline's own words. */
export function viewText(detail: CompositionDetail, view: ViewContext | null | undefined): string {
  if (!view) return "";
  const at = placedLeaves(detail.shotsInOrder).find((shot) => view.time >= shot.start && view.time < shot.start + shot.seconds);
  const playhead = `The playhead is at ${s(view.time)} s${at ? `, ${s(view.time - at.start)} s into scene ${at.slot}` : ""}.`;
  let picked = "Nothing is picked on the timeline.";
  if (view.picked) {
    const shot = sceneOf(detail.shotsInOrder, view.picked!.slot);
    if (view.picked.kind === "shot") picked = `Picked: scene ${view.picked.slot}${shot ? ` (${s(shot.start)}–${s(shot.start + shot.seconds)} s)` : ""}.`;
    else {
      const cue = shot?.elements.find((c) => c.id === (view.picked as { id: string }).id);
      picked = `Picked: cue ${view.picked.id} in scene ${view.picked.slot}${cue ? ` (${cue.kind}, ${s(cue.start)}–${s(cue.start + cue.duration)} s of the scene)` : ""}.`;
    }
  }
  return `${playhead} ${picked} "This", "here" or "now" mean these unless the owner says otherwise.`;
}

const quoted = (text: string) => `> ${text.trim().replaceAll("\n", "\n> ")}`;

/** "Ask before big changes" (D-3, T4.4): the owner's drawer toggle, told on each turn it is on for. */
export const PLAN_FIRST =
  'The owner asks you to plan big changes first: before any edit that touches more than one scene, make no edit and answer with a short numbered plan in the Script\'s terms (each line the moment or scene it changes and how), then wait for the owner to say "go". An edit inside one scene goes ahead without a plan.';

/** Where the owner is now, what they mention (HomeStudio#114), and what they ask: the end of every turn's prompt. */
function askText(detail: CompositionDetail, view: ViewContext | null | undefined, text: string, mentions: ResolvedMention[], planFirst: boolean): string {
  const where = viewText(detail, view);
  const mentioned = mentionsText(mentions);
  return [...(where ? ["## What the owner sees now", where, ""] : []), ...(mentioned ? ["## What the owner mentions", mentioned, ""] : []), ...(planFirst ? ["## Plan first", PLAN_FIRST, ""] : []), "## What the owner asks", quoted(text)].join("\n");
}

/** A later turn: that the Script may have changed, then where the owner is now, what they mention and what they ask. */
export function turnPrompt(detail: CompositionDetail, view: ViewContext | null | undefined, text: string, mentions: ResolvedMention[] = [], planFirst = false): string {
  return [SCRIPT_AGAIN, "", askText(detail, view, text, mentions, planFirst)].join("\n");
}

/**
 * The shapes it renders in (ADR 0003): one cut, every format playing the same files. With more than
 * one, the scenes must lay themselves out for each, and Claude can look at each with `snapshot`.
 */
export function formatsText(detail: CompositionDetail): string[] {
  const formats = detail.formats ?? [];
  const named = formats.map((f, i) => `${f.id} (${f.width}×${f.height}${i === 0 ? ", its own: index.html is laid out in it" : ""})`).join(", ");
  if (formats.length < 2)
    return [
      "## Formats",
      `It renders in ${named || `${detail.width}×${detail.height}`}. More can be added (16:9, 9:16, …) and play the same files, so lay scenes out by the frame's size, not in pixels for this one shape.`,
      "",
    ];
  return [
    "## Formats",
    `It renders in ${named}: one cut, and every format plays the same files. Each format's root is index.html at its size, saying \`data-format="<id>"\` on the root and \`--hs-w\` / \`--hs-h\` on :root.`,
    "- Lay every scene out for each format: sizes and positions from the frame (percentages, `var(--hs-w)`, `var(--hs-h)`), and `#root[data-format=\"16x9\"] …` rules where a format needs its own layout. Never fixed pixels for one shape.",
    "- Every scene fills each format by itself (each format plays copies of the scenes sized for it). Frame each shot by its target (the regions its data track records), so each format crops the same film for its shape; where one format needs another value, give it beside the shared one as `data-<name>-<format id>` (`data-target-16x9=\"rect:…\"`, `data-crop-9x16=…`) and that format takes it. Words stay in each format's safe zones (title-safe: 80% of the frame).",
    "- `npx hyperframes snapshot` sees only index.html: use the homestudio `snapshot` tool with a format and seconds to see the others, then Read the pictures it names.",
    "",
  ];
}

/** HyperFrames' skills, from its plugin, and when each is worth loading. */
const SKILLS = [
  "## HyperFrames' skills",
  "HyperFrames' own skills are loaded (plugin `hyperframes`). Load `hyperframes:hyperframes-core` with the Skill tool before your first edit: it is the composition contract. Then, when the request calls for it:",
  "- the same plugin's Studio skill, for a project people open in an editor: how scenes, captions and tracks are laid out so the timeline stays readable;",
  "- `hyperframes:hyperframes-animation` for motion (GSAP and the other runtimes), `hyperframes:hyperframes-keyframes` for keyframed moves;",
  "- `hyperframes:hyperframes-creative` for type, colour and layout; `hyperframes:embedded-captions` for captions; `hyperframes:hyperframes-audio` for sound;",
  `- \`hyperframes:hyperframes-registry\` for ready-made blocks and components (\`${HYPERFRAMES_NPX} catalog --query …\`, then \`add\`).`,
  `Where a skill says to run the CLI through its plugin launcher, or as \`npx hyperframes\`, run \`${HYPERFRAMES_NPX} <command>\` here instead: that is the one version this session may run. Skip the skills' steps for briefs, storyboards and approvals: the owner is here, and asks for what they want.`,
  "",
];

/** The first turn: the composition, its timeline, its files, the MCP tools and the rules, then the owner's message. */
export function firstPrompt(detail: CompositionDetail, files: string[], view: ViewContext | null | undefined, text: string, options: { skills?: boolean; mentions?: ResolvedMention[]; planFirst?: boolean; script?: Script | null } = {}): string {
  const fileSet = new Set(files);
  const kind = detail.source
    ? `It was brought in from ${detail.source.producer}'s \`${detail.source.path}\`: HomeStudio's shot tools refuse it, but its cues and variables are edited with the tools below (this is HomeStudio's copy; ${detail.source.producer}'s project is never touched), and anything else by editing its files here.`
    : `HomeStudio made it: change shots and cues with HomeStudio's tools, and anything else in its HTML.`;
  return [
    `You're working with the owner on the HomeStudio composition "${detail.name}". Your working directory is its folder: a HyperFrames project, ${detail.width}×${detail.height}, ${s(detail.seconds)} s.`,
    kind,
    "",
    "## What it's for",
    ...aboutText(detail),
    "",
    "## The timeline the owner sees",
    timelineText(detail, fileSet),
    "",
    ...(options.script ? ["## The Script", scriptText(options.script), ""] : []),
    ...formatsText(detail),
    "## Files",
    files.length ? files.join(", ") : "(none)",
    "`index.html` plays the scenes; each scene's sub-composition holds its clip and cues.",
    "",
    "## HomeStudio's MCP server",
    `You're connected to \`homestudio\`, HomeStudio's own MCP server. ${READ_TOOLS}; ${ANY_TOOLS}${detail.source ? "" : `; ${WRITE_TOOLS}`}; ${COMMENT_TOOLS}. Each takes the composition's name, "${detail.name}".`,
    "What's above is the timeline and the Script as of this message, so start on the owner's request without exploring; the owner may edit it between messages, so call `composition` or `script` when a later message needs them fresh.",
    "",
    ...(options.skills ? SKILLS : []),
    "## How to cut",
    ...HOW_TO_CUT,
    '- Say in your answer which moments you cut around, by their words (from "◆ Click Export" to the end of "that\'s it").',
    "",
    "## How to work",
    '- Edit in place, by HyperFrames\' rules: timed elements carry `class="clip"`, `data-start` and `data-duration`; ids stay unique; no network, clocks or unseeded randomness; one paused timeline per composition at `window.__timelines[id]`.',
    `- After an edit run \`${HYPERFRAMES_NPX} lint\` (and \`check\` before you finish); \`${HYPERFRAMES_NPX} snapshot --at <seconds>\` shows a moment, \`${HYPERFRAMES_NPX} timeline --json\` every clip.`,
    "- The owner watches the player reload as you change files. Never film or render, but for `add_recipe_scene` when the owner asks for a new scene: when a change needs other footage, say what to film, or change a linked scene's variables for the owner to save and film.",
    CARD_RULE,
    MENTION_RULE,
    COMMENT_RULE,
    "- Answer in a few lines: what you changed, where, and anything the owner should look at.",
    "",
    askText(detail, view, text, options.mentions ?? [], options.planFirst ?? false),
  ].join("\n");
}
