/**
 * An editing session held to one clip: `/mcp/compose?scope=<composition>:<slot>[,<slot>][@<start>-<end>]`.
 * Reads stay open; every write tool refuses (409 `out_of_scope`) an edit whose composition, scene or
 * span falls outside it, so an agent working one clip's comments can't change the rest of the cut.
 *
 * What a write is checked against:
 * - its composition: the route's `:name` (or `render`'s `composition`), the scope's and no other;
 * - the scenes it names (`slot`, `slots`, anywhere in its arguments: a cue's, a comment's element, each of
 *   `retime_cues`' edits), every one of them the scope's, or inside a holding scene that is (a scope on a
 *   scene that holds scenes covers its scenes, at any depth);
 * - a comment it answers, resolves or reopens: pinned to a scope's scene, or its span meeting the scope's;
 * - an edit in seconds of the cut that names no scene (`cut_range`, `add_comment`): inside the scope's span,
 *   its `@start-end` when it says one, else its scenes' own spans;
 * - `set_framing`: the scene whose file it frames;
 * - `undo` and `redo`: only a change this scope made (the session's ledger, kept while the engine runs);
 * - `render` makes nothing change, so it's allowed on the composition.
 * Anything else that names no scene changes the whole composition (its order, its sound, its formats,
 * its footage) and is refused.
 */

export interface EditScope {
  composition: string;
  slots: string[];
  /** Seconds of the cut the scope covers, when it says. */
  range: { start: number; end: number } | null;
}

/** A scope as the URL says it, or why it can't be read. */
export function parseScope(text: string): EditScope {
  const m = /^([^:@]+):([^@]+?)(?:@(\d+(?:\.\d+)?)-(\d+(?:\.\d+)?))?$/.exec(text.trim());
  if (!m) throw new ScopeError(`A scope is <composition>:<slot>[,<slot>][@<start>-<end>], not "${text}".`);
  const slots = m[2]!.split(",").map((s) => s.trim()).filter(Boolean);
  if (!slots.length) throw new ScopeError(`A scope names at least one scene: "${text}".`);
  const range = m[3] !== undefined ? { start: Number(m[3]), end: Number(m[4]) } : null;
  if (range && !(range.end > range.start)) throw new ScopeError(`A scope's span ends after it starts: "${text}".`);
  return { composition: m[1]!.trim(), slots, range };
}

export const scopeText = (s: EditScope): string => `${s.composition}:${s.slots.join(",")}${s.range ? `@${s.range.start}-${s.range.end}` : ""}`;

export class ScopeError extends Error {}

/** What the check reads, each a route's own answer. */
export interface ScopeReads {
  /** Each scene's place in the cut, in seconds, at any depth: `path` is the holding scenes it is inside, outermost first. */
  scenes(name: string): Promise<{ slot: string; start: number; seconds: number; path?: string[] }[]>;
  comment(name: string, id: string): Promise<{ start: number; end: number; element?: { slot: string } } | null>;
  /** The scene a sub-composition file is, for `set_framing`. */
  framedSlot(name: string, src: string): Promise<string | null>;
  /** What undo (or redo) would take back (or bring back) now, by its history entry. */
  next(name: string, which: "undo" | "redo"): Promise<string | null>;
}

export interface ScopedCall {
  tool: string;
  /** The route's path pattern: `/api/compositions/:name/…`. */
  url: string;
  args: Record<string, unknown>;
}

const EPS = 1e-6;

/** Why this write falls outside the scope, or null when it doesn't. `made` is the history entries this scope's own edits left. */
export async function outOfScope(scope: EditScope, call: ScopedCall, reads: ScopeReads, made: ReadonlySet<string>): Promise<string | null> {
  const where = scopeText(scope);
  const onComposition = call.url.startsWith("/api/compositions/:name");
  const name = onComposition ? call.args.name : call.tool === "render" ? call.args.composition : undefined;
  if (typeof name !== "string") return `\`${call.tool}\` doesn't edit "${scope.composition}"'s scenes, and this session may only edit ${where}.`;
  if (name !== scope.composition) return `This session may only edit ${where}, not "${name}".`;
  if (call.tool === "render") return null;

  if (call.tool === "undo" || call.tool === "redo") {
    const next = await reads.next(name, call.tool);
    if (next !== null && made.has(next)) return null;
    return `\`${call.tool}\` would ${call.tool === "undo" ? "take back" : "bring back"} ${next ? `"${next}"` : "nothing"}, which this session didn't make: it may only ${call.tool} its own edits of ${where}. Make the opposite edit instead.`;
  }

  // `delete_items` names scenes and sounds together: a sound is the whole composition's, whatever scenes come with it.
  if (Array.isArray(call.args.sounds) && call.args.sounds.length) return `\`${call.tool}\` with sounds changes the whole composition's sound: this session may only edit ${where}.`;

  const slots = slotsIn(call.args);
  let outside = slots.filter((s) => !scope.slots.includes(s));
  // A scene inside a holding scene of the scope is the scope's too.
  if (outside.length) {
    const placed = await reads.scenes(name);
    outside = outside.filter((s) => !insideScope(scope, placed, s));
  }
  if (outside.length) return `This session may only edit ${where}, not ${outside.map((s) => `"${s}"`).join(", ")}.`;
  if (slots.length) return null;

  const span = await spanOf(scope, reads);
  const commentId = /\/comments\/:id(\/|$)/.test(call.url) ? call.args.id : undefined;
  if (typeof commentId === "string") {
    const c = await reads.comment(name, commentId);
    if (!c) return null; // The route answers that there's no such comment.
    if (c.element && (scope.slots.includes(c.element.slot) || insideScope(scope, await reads.scenes(name), c.element.slot))) return null;
    if (span && c.start <= span.end + EPS && c.end >= span.start - EPS) return null;
    return `Comment ${commentId} (${c.start}–${c.end} s) isn't on ${where}: this session may only act on that clip's comments.`;
  }
  if (call.tool === "set_framing" && typeof call.args.src === "string") {
    const slot = await reads.framedSlot(name, call.args.src);
    return slot !== null && scope.slots.includes(slot) ? null : `${call.args.src} isn't ${where}'s scene: this session may only frame its own.`;
  }
  if (call.tool === "cut_range" || call.tool === "add_comment") {
    const start = Number(call.args.start);
    const end = call.args.end === undefined ? start : Number(call.args.end);
    if (span && start >= span.start - EPS && end <= span.end + EPS) return null;
    return `${start}–${end} s isn't inside ${where}${span ? ` (${span.start}–${span.end} s)` : ""}: this session may only change that span.`;
  }
  return `\`${call.tool}\` changes the whole composition, not one scene: this session may only edit ${where}.`;
}

/** Whether a scene is inside a holding scene the scope names. */
function insideScope(scope: EditScope, placed: { slot: string; path?: string[] }[], slot: string): boolean {
  const path = placed.find((s) => s.slot === slot)?.path ?? [];
  return path.some((holder) => scope.slots.includes(holder));
}

/** Every scene an edit names: `slot` and `slots`, at any depth of its arguments. */
export function slotsIn(value: unknown, out: string[] = []): string[] {
  if (Array.isArray(value)) for (const v of value) slotsIn(v, out);
  else if (value && typeof value === "object") {
    for (const [key, v] of Object.entries(value)) {
      if (key === "slot" && typeof v === "string") out.push(v);
      else if (key === "slots" && Array.isArray(v)) out.push(...v.filter((s): s is string => typeof s === "string"));
      else slotsIn(v, out);
    }
  }
  return [...new Set(out)];
}

/** The seconds of the cut the scope covers: its own span, else from its first scene's start to its last one's end. */
async function spanOf(scope: EditScope, reads: ScopeReads): Promise<{ start: number; end: number } | null> {
  if (scope.range) return scope.range;
  const ours = (await reads.scenes(scope.composition)).filter((s) => scope.slots.includes(s.slot));
  if (!ours.length) return null;
  return { start: Math.min(...ours.map((s) => s.start)), end: Math.max(...ours.map((s) => s.start + s.seconds)) };
}
