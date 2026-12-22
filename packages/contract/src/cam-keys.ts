/**
 * A game's `cam` parameter, read and written in one place: `t:who/back/up/bearing/blend/look` steps joined with
 * `+`, from a clip second on, framing bodies joined with `&` (or `all`) from `back` metres away and
 * `up` metres over the floor at `bearing` degrees round them, arriving over `blend` seconds.
 *
 * `look` is the last field and is optional: what the key aims at, in place of the middle of the
 * bodies it frames. Without it the producer aims a chest's height over the *lowest* body it frames,
 * so one knocked down, launched or grown pulls the frame onto the floor. A key with no look is left exactly as it was.
 *
 * Reading never throws: a step whose numbers don't parse still gives up its time and its bodies,
 * because Auto reads `cam` off films filmed by producers HomeStudio doesn't version.
 */

/** What a key aims at, as its `look` field says it. */
export type CamLook = { kind: "body"; who: string } | { kind: "height"; metres: number } | { kind: "point"; x: number; z: number };

/** One `cam` step. The numbers are absent where the step's own text doesn't parse as one. */
export interface CamKey {
  /** The clip second it takes force. */
  at: number;
  /** The bodies it frames, by role; `all` is left as the single word `all`. */
  who: string[];
  back?: number;
  up?: number;
  bearing?: number;
  blend?: number;
  /** What it aims at; absent for a key that names no look — the bodies it frames. */
  look?: CamLook;
  /** The step's own text, trimmed, so a key nobody edited is written back unchanged. */
  text: string;
}

const num = (s: string | undefined): number | undefined => {
  const t = (s ?? "").trim();
  if (!t) return undefined;
  const n = Number(t);
  return Number.isFinite(n) ? n : undefined;
};

/** A step's `look` field, or undefined for one that names none or names nonsense. */
export function camLook(field: string | undefined): CamLook | undefined {
  const s = (field ?? "").trim();
  if (!s) return undefined;
  if (s.startsWith("@")) {
    const who = s.slice(1).trim();
    return who ? { kind: "body", who } : undefined;
  }
  if (s.includes(",")) {
    const parts = s.split(",");
    if (parts.length !== 2) return undefined;
    const x = num(parts[0]);
    const z = num(parts[1]);
    return x !== undefined && z !== undefined ? { kind: "point", x, z } : undefined;
  }
  const metres = num(s);
  return metres !== undefined ? { kind: "height", metres } : undefined;
}

/** A look as its field's text: what `camKeys` reads back. */
export const lookText = (look: CamLook): string => (look.kind === "body" ? `@${look.who}` : look.kind === "height" ? String(look.metres) : `${look.x},${look.z}`);

/** A look in the studio's own words, for a label. */
export const lookWords = (look: CamLook | undefined): string =>
  look === undefined ? "the bodies it frames" : look.kind === "body" ? look.who : look.kind === "height" ? `${look.metres} m over the floor` : `${look.x}, ${look.z} on the floor`;

/** The `cam` steps in clip order; an empty list for anything that isn't a `cam` text. */
export function camKeys(cam: unknown): CamKey[] {
  if (typeof cam !== "string") return [];
  return cam
    .split("+")
    .flatMap((raw) => {
      const text = raw.trim();
      const colon = text.indexOf(":");
      if (colon <= 0) return [];
      const at = num(text.slice(0, colon));
      if (at === undefined) return [];
      const fields = text.slice(colon + 1).split("/");
      const who = (fields[0] ?? "").split("&").map((w) => w.trim()).filter(Boolean);
      if (who.length === 0) return [];
      const key: CamKey = { at, who, text };
      const back = num(fields[1]);
      const up = num(fields[2]);
      const bearing = num(fields[3]);
      const blend = num(fields[4]);
      if (back !== undefined) key.back = back;
      if (up !== undefined) key.up = up;
      if (bearing !== undefined) key.bearing = bearing;
      if (blend !== undefined) key.blend = blend;
      const look = camLook(fields[5]);
      if (look) key.look = look;
      return [key];
    })
    .sort((a, b) => a.at - b.at);
}

/**
 * `cam` with key `index`'s look set (or taken away, with null), and every other key's text exactly as
 * it was: the keys the owner didn't touch are never reformatted, so an edit here is the one change the
 * producer films again. `index` counts the keys as `camKeys` orders them. Out of range, `cam` comes back
 * unchanged. A key written with no blend is given one (`0`, which is what it meant), since the look
 * sits after it.
 */
export function withLook(cam: string, index: number, look: CamLook | null): string {
  const steps = cam.split("+");
  // The steps that are keys, in the text's own order, then in clip order: `index` counts the second,
  // and the one it picks is rewritten where it sits in the first. Two steps of one text stay apart.
  const read = steps.flatMap((raw, at) => (camKeys(raw).length ? [{ at, key: camKeys(raw)[0]! }] : []));
  const which = [...read].sort((a, b) => a.key.at - b.key.at)[index];
  if (!which) return cam;
  const text = which.key.text;
  const colon = text.indexOf(":");
  const fields = text.slice(colon + 1).split("/");
  while (fields.length < 5) fields.push("0");
  if (look === null) fields.length = 5;
  else fields[5] = lookText(look);
  steps[which.at] = `${text.slice(0, colon)}:${fields.join("/")}`;
  return steps.join("+");
}
