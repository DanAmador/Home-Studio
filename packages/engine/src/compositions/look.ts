import { openComposition } from "@hyperframes/sdk";
import { Held } from "../held";

type Doc = Awaited<ReturnType<typeof openComposition>>;

/** A page opened only to be looked at: the reading half of what `openComposition` answers. */
export type Look = Pick<Doc, "getElements" | "getRootElements" | "getVariableDeclarations">;

/** The pages last looked at, by their whole text: 4 million characters of it, some twenty big edits' pages. */
const LOOKS = new Held<{ html: string; look: Look }>(4 * 2 ** 20, ({ html }) => html.length + 1000);

/**
 * A page's elements, parsed once for as long as its text is the same: one edit looks at the same index and at every scene's
 * file many times over, and changes one or two of them. What it answers is shared, so it is for looking alone; a page to
 * change is opened with `openComposition`.
 */
export async function lookAt(html: string): Promise<Look> {
  const kept = LOOKS.get(html);
  if (kept) return kept.look;
  const doc = await openComposition(html);
  const elements = doc.getElements();
  const roots = doc.getRootElements();
  const variables = doc.getVariableDeclarations();
  return LOOKS.set(html, { html, look: { getElements: () => [...elements], getRootElements: () => [...roots], getVariableDeclarations: () => [...variables] } }).look;
}
