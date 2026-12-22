import type { NarrationBrief } from "@homestudio/contract/api";
import type { CallTool } from "../nodes";

/**
 * The words a composition's voice has corrected (Check the words, or a hand fix: `edit_word` keeps the heard text as `heard`), by the word's
 * id in its file (`w12`), which is the id the recording's words track gives it. A step that reads words to Claude shows these, so a fixed
 * word reaches the prompt, never the transcriber's first hearing. Empty with no composition. ponytail: matches by id alone, so it
 * assumes the composition's voice is the recording's own transcript, not another take of it.
 */
export async function fixedWords(call: CallTool, composition: { id: string } | undefined): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!composition) return out;
  const brief = (await call("narration_brief", { name: composition.id })) as NarrationBrief;
  for (const v of brief.voices)
    for (const w of v.words) if (w.heard !== undefined && w.heard !== w.text) out.set(w.id.slice(w.id.indexOf(":") + 1), w.text);
  return out;
}
