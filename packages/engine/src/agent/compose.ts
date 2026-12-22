import Ajv2020 from "ajv/dist/2020.js";
import type { ComposeAnswer, ComposeRequest, Script } from "@homestudio/contract/api";
import { HYPERFRAMES_NPX } from "../compositions/check";
import { DENIED_INSTALLS, DENIED_READS } from "./claude-cli";
import type { ToolSet } from "../tool-sets";
import { CARD_RULE, HOW_TO_CUT, scriptText } from "./conversation-prompt";

/**
 * The compose job (issue #30): Sonnet as a composition's main driver. Its session runs in the
 * composition's folder (a HyperFrames project) with HomeStudio's MCP write tools for shots and cues,
 * may edit the project's HTML for anything else, and may run the pinned HyperFrames CLI to lint, check, read
 * the timeline and take snapshots. It never films or renders: it says which shots are missing.
 */

/** The tools a compose session may use. Edits stay in its folder, the CLI's own rule for a session's working directory. */
export const COMPOSE_TOOLS = {
  allowed: [
    "mcp__homestudio__*",
    "Read(./**)",
    "Edit",
    "Write",
    // The skills of the plugins it's given: HyperFrames' own rules for compositions.
    "Skill",
    // The CLI, at the engine's own pinned version: a rule is a prefix of the command, so each names the launcher the prompts tell the session to type.
    `Bash(${HYPERFRAMES_NPX} lint:*)`,
    `Bash(${HYPERFRAMES_NPX} check:*)`,
    `Bash(${HYPERFRAMES_NPX} timeline:*)`,
    `Bash(${HYPERFRAMES_NPX} snapshot:*)`,
    // The registry, as HyperFrames' registry skill uses it: search the catalog, add a block or component to the project.
    `Bash(${HYPERFRAMES_NPX} catalog:*)`,
    `Bash(${HYPERFRAMES_NPX} add:*)`,
  ],
  denied: ["NotebookEdit", "WebFetch", "WebSearch", ...DENIED_READS, ...DENIED_INSTALLS],
};

/**
 * The MCP tool sets a compose session loads (tool-sets.ts): the editing ones its prompt names, the shots it composes from
 * and the owner's library; not filming, rendering, a source's cuts, projects or workflow runs, which it never does.
 */
export const COMPOSE_SETS: readonly ToolSet[] = ["studio", "scenes", "cues", "camera", "sound", "library", "comments", "shots"];

const LINE = { type: "object", additionalProperties: false, required: ["what", "why"], properties: { what: { type: "string" }, why: { type: "string" } } } as const;

/** The answer a compose session must give, passed to the CLI as `--json-schema`. */
export const COMPOSE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["summary", "changes", "missingShots"],
  properties: {
    summary: { type: "string", description: "what the composition is now, in one or two sentences" },
    changes: { type: "array", items: LINE, description: "each change made, and why" },
    missingShots: { type: "array", items: LINE, description: "shots the brief needs that no filmed shot gives: what to film, and why" },
  },
} as const;

const validate = new Ajv2020({ allErrors: false }).compile(COMPOSE_SCHEMA);

/** The answer, or why it doesn't fit the schema, in words. */
export function parseCompose(output: unknown): ComposeAnswer | string {
  if (output === undefined) return "the session answered without the structured output";
  if (!validate(output)) {
    const e = validate.errors?.[0];
    return e ? `${e.instancePath || "the answer"} ${e.message ?? "is invalid"}` : "the answer is invalid";
  }
  return output as ComposeAnswer;
}

/** The compose job's first turn: the brief, the Script as the job starts (T3.4), how to cut and how to work. */
export function composePrompt(input: ComposeRequest, script: Script | null = null): string {
  return [
    `You are editing the HomeStudio composition "${input.composition}" toward what the owner asked for:`,
    "",
    `> ${input.brief.trim().replaceAll("\n", "\n> ")}`,
    "",
    ...(script ? ["The Script, as this job starts:", scriptText(script), ""] : []),
    "This folder is the composition: a HyperFrames project. `index.html` plays one sub-composition per shot,",
    "end to end; `compositions/<slot>.html` holds a shot's clip and its cues (`class=\"clip cue\" data-cue=…`).",
    "",
    "How to cut:",
    ...HOW_TO_CUT,
    "- Say in each of `changes` which moments it cut around, by their words.",
    "",
    "How to work:",
    "- `script` reads the Script again: the video's moments in seconds of the composition (the narration's sentences, each action in words, beats, marks,",
    "  open comments), each with an id that `set_anchor` (`moment: <id>`) and `mention` take.",
    "- Call the homestudio `composition` tool before your first edit: what the video is for (`about`), its `language` (write its captions and cards in it),",
    "  its `meta`, and its shots in order, each with its clip's `copy` (title, what it shows) and its cues.",
    "- The Script places each filmed shot's actions, beats and marks; `shot_brief` tells the rest of what it did: each action's frame and the region it acted on,",
    "  its regions. `shots` and `shot` show its data track's columns and the regions it records (for a zoom's `target`).",
    "- `narration_brief` gives the voice's words in seconds of the composition, its sentences and its pauses: hold a cut or cue to a word with",
    "  `set_anchor` (`word`) when no moment of the Script fits, so it moves when the words do.",
    "- `timeline` reads the whole cut as the studio shows it (scenes with head, speed and holds, cues, camera keys, audio tracks and clips, words, captions, anchors and their flags);",
    "  `studio_state` says what the owner has open, the playhead and what's picked, for \"this clip\" or \"here\"; `mention` resolves mentions (or, with `picked: true`, what is picked) to what they name.",
    "- `comments` lists what the owner pinned to the cut as needing change; when the brief is to work through them, make each edit with `answers: <comment id>`,",
    "  then `resolve_comment`; `answer_comment` only when there's something to say beyond the edit itself.",
    "- Comments are for the owner, not a log: `changes` and the drawer already show each edit, so never write a comment to say what you did. `add_comment` only to ask",
    "  the owner a question the Script, the timeline and `studio_state` can't answer, or to flag something the brief asks that you won't or can't do.",
    "- Change shots and cues with `add_shots`, `remove_shot`, `set_cue` and `remove_cue_element`. They keep the files consistent.",
    "- `library` lists the owner's recordings (footage he made himself, in folders) and `add_recording` puts one on the cut as a scene, by reference, its voice on a voice track with its words.",
    "  A recording the prep has learned has tracks (its words, sounds, speakers, bits). To work on one: `recording_tracks` first (what is there, how far the prep is), `track_query` to find moments (laughs, long bits), `track_lines` to read the words, each line headed by its words' ids (`<w12-w19>`; `words: true` for every word's);",
    "  `cut_bits` makes a new composition of its bits, one change Undo takes back whole, and `cut_words` then cuts runs of words out of a bit by those same ids (`from`, `to`). Say when the prep is stale, queued or running before cutting from it.",
    "- A scene may play another composition (`composition` on it in `timeline`; `add_composition_scene` puts one in): to change what plays inside it, edit that composition itself.",
    "  When `studio_state` has a `target`, the owner is editing that composition from inside the open one (`path` is the way down), so \"here\" and what's picked are the target's.",
    "- Cut a range of the timeline out with `cut_range` (picture and sound, one change; the owner's marked range is `studio_state`'s `selection.range`, which `mention` resolves). Retime with `trim_scene_head`, `set_scene_speed`, `split_scene`, `set_scene_order` and `set_scene_length`, and a cue's timing with `edit_cue_element`; sound with `add_audio_file` (a file on this machine),",
    "  `add_audio_clip`, `edit_audio_clip` (move, trim, fades, gain) and `edit_audio_track` (mute, solo, voice, duck); words with `edit_word`, `cut_words` and `edit_captions`;",
    "  formats with `add_format` and `set_framing`. Each is one change `undo` takes back.",
    "- `caption_actions` puts a caption on each action of a scene's footage in the producer's words (a tutorial's steps), as one change.",
    "- Move a scene's camera with `set_camera`: frame a region at a shot size, or go wide, each holding until the next. Never over a camera action `shot_brief` lists as filmed.",
    CARD_RULE,
    "- For anything else (a caption across cuts), edit the HTML here by HyperFrames' rules: timed elements carry",
    "  `class=\"clip\"`, `data-start` and `data-duration`; ids stay unique; no network, no clocks, no unseeded randomness.",
    `- Run \`${HYPERFRAMES_NPX} check\` after editing, and \`${HYPERFRAMES_NPX} snapshot --at <seconds>\` to look at a moment (that launcher is the CLI this session may run).`,
    "- Never film or render. If the brief needs a shot no filmed shot gives, list it in `missingShots` instead.",
    "",
    "Answer with the structured output only: `summary`, every change in `changes` with why, and `missingShots`.",
  ].join("\n");
}

/** The fix-up turn when the answer didn't fit the schema. */
export const composeSchemaFix = (why: string) => `Your answer didn't fit the schema: ${why}. Answer again in the structured output.`;

/** The fix-up turn when HyperFrames' check found problems in what was left. */
export const composeCheckFix = (findings: string) =>
  ["HyperFrames' `check` found problems in the composition:", "", findings.trim(), "", "Fix them, run the check again, and answer again in the structured output."].join("\n");
