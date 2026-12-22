/**
 * A card line's words and its inline markup (`Cut <span class=accent>anything</span>`): when an edit of the words can be
 * written back into one text run, leaving every tag as it is. Shared by the engine (setLine) and the UI (the note a field shows).
 */
const decode = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&");
const encode = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** The inner HTML holds inline markup other than `<br>`. */
export const isStyled = (inner: string) => /<\/?(?!br\b)[a-zA-Z][^<>]*>/i.test(inner);

/**
 * The inner HTML with `words` in it and its tags kept, or null when the edit can't be written that way (the caller then
 * replaces the whole markup with the plain words). The rule: the old text (text runs, `<br>` a line break) and the new words
 * share a prefix and a suffix; what lies between must fall inside ONE text run, and that run's text is replaced in place.
 * An edit that spans runs, touches a line break, or sits exactly on the edge between two runs is a rewrite.
 */
export function keepStyling(inner: string, words: string): string | null {
  const parts = inner.split(/(<[^<>]*>)/);
  let plain = "";
  const runs: { part: number; start: number; end: number; text: string }[] = [];
  parts.forEach((p, i) => {
    if (i % 2) return void (/^<br\b/i.test(p) && (plain += "\n"));
    const text = decode(p);
    if (text) runs.push({ part: i, start: plain.length, end: plain.length + text.length, text });
    plain += text;
  });
  const lead = plain.length - plain.trimStart().length;
  const old = plain.trim();
  let p = 0;
  while (p < old.length && p < words.length && old[p] === words[p]) p++;
  let s = 0;
  while (s < old.length - p && s < words.length - p && old[old.length - 1 - s] === words[words.length - 1 - s]) s++;
  const a = lead + p;
  const b = lead + old.length - s;
  const put = words.slice(p, words.length - s);
  if (put.includes("\n")) return null;
  const inside = runs.filter((r) => r.start <= a && b <= r.end);
  if (inside.length !== 1) return null;
  const r = inside[0]!;
  parts[r.part] = encode(r.text.slice(0, a - r.start) + put + r.text.slice(b - r.start));
  return parts.join("");
}
