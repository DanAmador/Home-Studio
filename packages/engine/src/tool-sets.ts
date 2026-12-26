/**
 * The MCP tools in named sets (agents-watch-runs-cheaply 463), so a session loads only what its job uses:
 * `/mcp/compose?tools=runs,cut` lists those two sets' tools, and no `tools` lists every one, as before.
 * Each tool names its one set where it is declared (its route's `config.tool.set`, or `registerTool` in mcp.ts).
 */
export const TOOL_SETS = {
  studio: "Read and keep a composition: composition, timeline, script, studio_state, mention, snapshot, undo, redo, a new or copied one.",
  scenes: "The scenes on the cut: add, remove, trim, split, speed, order, group, an authored scene's HTML, blocks and alternatives.",
  cues: "What sits over a scene and how it looks: cues and their elements, overlays, looks, brands and formulas.",
  camera: "The camera and the shapes: zooms, anchors, following speakers, formats and their framing.",
  sound: "Sound and words: audio files, clips and tracks, transcripts, captions and the lines in each language.",
  cut: "A source's cuts as named ranges: add, move their edges, take words out, split, join, render, promote.",
  library: "The owner's recordings: folders, the prep and the tracks it made, words and bits.",
  projects: "Projects: what each piece of work is for, and what is in it.",
  shots: "The producers and what they film: recipes, catalogs, filmed shots and their briefs, check.",
  film: "Filming: film, refilm, an authored scene's footage, record, verify.",
  comments: "The owner's comments: read, answer, resolve, and each one's brief.",
  render: "Renders and where they go: render, cancel, render again, connections, send to YouTube.",
  runs: "Workflow runs and what made what: nodes, check, save, plan, run, watch, run again, cancel; history and exports.",
} as const;

export type ToolSet = keyof typeof TOOL_SETS;

/** Each set's name for a person, in the order a page lists them (`GET /api/tools`). */
export const TOOL_SET_TITLES: Record<ToolSet, string> = {
  studio: "The edit",
  scenes: "Clips and scenes",
  cues: "Captions, highlights and looks",
  camera: "Camera and shapes",
  sound: "Sound and words",
  cut: "Cuts",
  library: "Your recordings",
  projects: "Projects",
  shots: "Recipes and shots",
  film: "Filming",
  comments: "Comments",
  render: "Exports",
  runs: "Workflows and history",
};

export const TOOL_SET_NAMES = Object.keys(TOOL_SETS) as ToolSet[];

/** Why a `tools` parameter can't be read: a set that isn't one. */
export class ToolSetError extends Error {}

/** `runs,cut` as the sets it names; an empty or absent parameter is every set (undefined). */
export function parseToolSets(said: unknown): Set<ToolSet> | undefined {
  if (typeof said !== "string" || !said.trim()) return undefined;
  const names = said.split(",").map((s) => s.trim()).filter(Boolean);
  const unknown = names.filter((n) => !Object.hasOwn(TOOL_SETS, n));
  if (unknown.length) throw new ToolSetError(`No tool set ${unknown.map((n) => `"${n}"`).join(", ")}. There are: ${TOOL_SET_NAMES.join(", ")}.`);
  return new Set(names as ToolSet[]);
}

/** An MCP URL that asks for these sets only, beside whatever query it has (`scope`). */
export function withToolSets(url: string, sets: readonly ToolSet[]): string {
  return `${url}${url.includes("?") ? "&" : "?"}tools=${sets.join(",")}`;
}
