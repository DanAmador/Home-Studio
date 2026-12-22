/** The shortest a scene's element may be made by dragging, so one can't be left never playing. */
const LEAST = 0.05;

/** One find-and-replace for `PUT /api/compositions/:name/scenes/:slot/html`: `find` must be in the file exactly once. */
export interface RetimeEdit {
  find: string;
  replace: string;
}

/** Three decimals, as the engine keeps a scene's times, and no trailing zeroes. */
const secs = (n: number): string => String(Math.round(n * 1000) / 1000);

const set = (attrs: string, name: string, value: string): string =>
  new RegExp(`\\b${name}="[^"]*"`).test(attrs) ? attrs.replace(new RegExp(`\\b${name}="[^"]*"`), `${name}="${value}"`) : `${attrs} ${name}="${value}"`;

/**
 * The edit that puts one of a scene's elements at another time, as the owner drags its bar: the element's own
 * opening tag, rewritten with the times it is dragged to and nothing else touched, so what the producer wrote
 * around it survives. Null when the scene has no such element, or when it is already where it is being put,
 * so a drag that goes nowhere sends nothing and makes no change for Undo to take back.
 */
export function retimeEdit(html: string, id: string, at: { start?: number; duration?: number }): RetimeEdit | null {
  const tag = new RegExp(`<([a-zA-Z][\\w-]*)\\b([^<>]*\\bid="${id}"[^<>]*)>`);
  const found = html.match(tag);
  if (!found) return null;
  const attrs = found[2]!;
  const was = { start: Number(attrs.match(/\bdata-start="([^"]*)"/)?.[1] ?? 0), duration: Number(attrs.match(/\bdata-duration="([^"]*)"/)?.[1] ?? NaN) };
  const start = Math.max(0, at.start ?? was.start);
  const duration = Math.max(LEAST, at.duration ?? was.duration);
  let next = set(attrs, "data-start", secs(start));
  if (Number.isFinite(duration)) next = set(next, "data-duration", secs(duration));
  if (next === attrs) return null;
  return { find: found[0]!, replace: `<${found[1]}${next}>` };
}
