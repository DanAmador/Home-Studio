import type { Comment, CompositionDetail } from "@homestudio/contract/api";
import { placedLeaves, sceneOf } from "@homestudio/contract/scenes";

/**
 * "Copy brief for Claude Code" (a scene's or a comment's right-click): a prompt for a Claude Code session
 * outside the studio that works one clip's open comments and changes nothing else. It names the
 * composition, the scene(s) and span, the comments with their words, threads and pins, and HomeStudio's
 * MCP server held to that clip (`/mcp/compose?scope=…`, which refuses any edit outside it). A brought-in
 * composition's scenes are written by its project's build script, so its brief says how to change one
 * scene there and check nothing else moved. Pure.
 */

const r3 = (n: number) => Math.round(n * 1000) / 1000;

export interface BriefTarget {
  slots: string[];
  /** Seconds of the cut, when the brief is a comment's. */
  range: { start: number; end: number } | null;
  comments: Comment[];
}

/** A scene's brief: the open comments pinned to it or meeting its span. */
export function sceneTarget(detail: CompositionDetail, slot: string, comments: Comment[]): BriefTarget {
  const s = sceneOf(detail.shotsInOrder, slot);
  const on = (c: Comment) => c.element?.slot === slot || (!!s && c.start < s.start + s.seconds && c.end > s.start) || (!!s && c.start === c.end && c.start >= s.start && c.start < s.start + s.seconds);
  return { slots: [slot], range: null, comments: comments.filter((c) => c.state === "open" && on(c)) };
}

/** A comment's brief: the scene it's pinned to, else the scenes (at any depth, those that play footage) its span meets, held to its span. */
export function commentTarget(detail: CompositionDetail, comment: Comment): BriefTarget {
  const slots = comment.element
    ? [comment.element.slot]
    : placedLeaves(detail.shotsInOrder)
        .filter((s) => (comment.end > comment.start ? s.start < comment.end && s.start + s.seconds > comment.start : comment.start >= s.start && comment.start < s.start + s.seconds))
        .map((s) => s.slot);
  return { slots, range: comment.end > comment.start ? { start: r3(comment.start), end: r3(comment.end) } : null, comments: [comment] };
}

export const scopeOf = (name: string, t: BriefTarget): string => `${name}:${t.slots.join(",")}${t.range ? `@${t.range.start}-${t.range.end}` : ""}`;

/** The MCP server's address held to the target, its scope readable (`:`, `,` and `@` are fine in a query). */
export function scopedUrl(engine: string, name: string, t: BriefTarget): string {
  const scope = encodeURIComponent(scopeOf(name, t)).replace(/%3A/g, ":").replace(/%2C/g, ",").replace(/%40/g, "@");
  return `http://${engine}/mcp/compose?scope=${scope}`;
}

const quote = (words: string) => `"${words.replace(/\s+/g, " ").trim()}"`;
const list = (xs: string[]) => (xs.length < 2 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);

function commentLines(c: Comment): string[] {
  const pins = [
    c.element && `pinned to the cue ${c.element.id} of ${c.element.slot}`,
    c.box && `a box on the picture at x ${c.box.x}, y ${c.box.y}, ${c.box.w} wide, ${c.box.h} high (shares of it)`,
  ].filter(Boolean);
  const lines = [`- ${c.id}, ${r3(c.start)}–${r3(c.end)} s${pins.length ? `, ${pins.join("; ")}` : ""}: ${quote(c.words)}`];
  for (const t of c.thread) lines.push(`    ${t.who === "owner" ? "Owner" : "Claude"}: ${quote(t.words)}`);
  return lines;
}

export function briefFor({ detail, target, engine }: { detail: CompositionDetail; target: BriefTarget; engine: string }): string {
  const name = detail.name;
  const scenes = target.slots.flatMap((slot) => sceneOf(detail.shotsInOrder, slot) ?? []);
  const where = scenes.map((s) => `${s.slot} (${r3(s.start)}–${r3(s.start + s.seconds)} s of the cut)`);
  const sceneWords = `${target.slots.length > 1 ? "scenes" : "scene"} ${list(where.length ? where : target.slots)}`;
  const own = list(target.slots);
  const url = scopedUrl(engine, name, target);
  const ids = target.comments.map((c) => c.id);
  const lines: string[] = [
    `Work one clip of the HomeStudio composition "${name}": the ${sceneWords}${target.range ? `, ${target.range.start}–${target.range.end} s` : ""}.`,
    `Change only ${own}: nothing else in the cut, and no other composition.`,
    "",
    target.comments.length ? `Open ${target.comments.length > 1 ? "comments" : "comment"} on it, what the owner asked for:` : "No comment is open on it: ask the owner what to change before changing anything.",
    ...target.comments.flatMap(commentLines),
    "",
    "Tools: HomeStudio's MCP server, held to this clip:",
    `  ${url}`,
    `Every read is open; an edit of anything but ${own} is refused as out_of_scope. If your homestudio tools aren't on this address, add it and start a new session before you edit:`,
    `  claude mcp add --transport http homestudio-clip '${url}'`,
    "and edit only through that server.",
    "",
  ];
  const answer = (n: number) => `${n}. \`answer_comment\` (\`name: "${name}"\`, the comment's \`id\`) with what you changed, in a sentence or two. Leave it open: the owner resolves it.`;
  if (detail.source) {
    const file = (slot: string) => `compositions/${slot}.html`;
    const files = list(target.slots.map(file));
    lines.push(
      `"${name}" was brought in from ${detail.source.producer}'s ${detail.source.path}: each scene's HTML is written by the project's build script in ${detail.folder}/score/ (build.py or the like, one function per scene). The edit tools don't change it; the script does.`,
      `Work ${ids.length > 1 ? "the comments one at a time" : "it"}:`,
      `1. Read first: \`comments\` (state open), \`script\` and \`composition\` for "${name}", and the script's own header for how it's run. Note what's already changed: git -C "${detail.folder}" status --short -- .`,
      `2. Edit only the build script's function that writes ${files}. Leave every other function as it is.`,
      "3. Rebuild with the script, as its header says.",
      `4. Check: git -C "${detail.folder}" diff --stat -- . must show nothing new but ${files}. If anything else changed, put it back and find out why.`,
      `5. Look at it: \`snapshot\` at seconds inside ${list(scenes.map((s) => `${r3(s.start)}–${r3(s.start + s.seconds)}`))}.`,
      answer(6),
      "Don't commit; the owner reviews the change in the studio.",
    );
  } else {
    lines.push(
      `Work ${ids.length > 1 ? "the comments one at a time" : "it"}:`,
      `1. Read first: \`comments\` (state open), \`composition\`, \`script\` and \`timeline\` for "${name}", and ${list(target.slots.map((s) => `\`read_scene_html\` (slot ${s})`))} when it's an authored scene.`,
      `2. Make the change in ${own} with the edit tools (edit_scene_html, edit_cue_element, set_cue, set_scene_variables…), passing \`answers: "<the comment's id>"\` on each edit. Edit through the tools only, never the files: a build script in the project's score/ folder, if there is one, would write over every scene.`,
      `3. Look at it: \`snapshot\` at seconds inside ${list(scenes.map((s) => `${r3(s.start)}–${r3(s.start + s.seconds)}`))}.`,
      answer(4),
    );
  }
  lines.push(`If a comment needs something outside ${own}, don't do it: say what it needs in \`answer_comment\`.`);
  return lines.join("\n");
}
