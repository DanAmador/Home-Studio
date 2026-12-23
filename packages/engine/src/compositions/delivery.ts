import type { CompositionDelivery, CompositionDeliveryEdit, DeliveryDestination, DeliveryField, DeliveryMetadata, SentVideo } from "@homestudio/contract/api";
import { CompositionError, type CompositionFolders } from "./record";

/**
 * What a composition goes out as, and which of its renders goes (HomeStudio#118): the title, description, tags,
 * CRM record, free fields and destinations it is delivered with, written once for the video, and the take that
 * ships in each format.
 *
 * It lives in the composition's folder (`delivery.json`), beside `comments.json`. Unlike a comment, a change here
 * is NOT recorded as an edit: naming the take that ships, or writing the description it is posted with, doesn't
 * change the cut, and an edit would make every render of the composition read "edited since this render"
 * (`asRendered`). So this is the one thing in the folder Undo doesn't take back.
 *
 * That goes double for `sent`, what has been uploaded where. An upload can't be undone by restoring a file, and
 * the link to a video that is live at its destination must not be lost to an Undo or to a later write of this
 * record; so only `appendSent` writes it, and it only ever adds.
 */

export const FILE = "delivery.json";

interface DeliveryFile {
  version: 1;
  delivery: CompositionDelivery;
}

/** YouTube's Science & Technology, where a studio's videos mostly belong. */
const DEFAULT_CATEGORY = "28";
/** A category as YouTube numbers them: digits only, so what goes to its API is never a string of the owner's making. */
const CATEGORY = /^[0-9]{1,4}$/;

export const EMPTY: CompositionDelivery = { title: "", description: "", tags: [], record: "", fields: [], destinations: [], ships: {}, formats: {}, madeForKids: false, categoryId: DEFAULT_CATEGORY, sent: [], updatedAt: null };

export const DESTINATIONS: readonly DeliveryDestination[] = ["hubspot", "youtube", "tiktok"];

const MAX_TEXT = 2000;
const MAX_TAGS = 30;
const MAX_FIELDS = 30;
/** A format's id, as the formats name themselves: `9x16`, `16x9`, `1x1`. */
const FORMAT = /^[a-z0-9][a-z0-9_.-]{0,31}$/;
/** A render's folder name: `20261018-200041-v5`. Never a path. */
const RENDER = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;

const bad = (message: string) => new CompositionError(400, message);

/**
 * The composition's delivery; a 404 where there is no such composition. What the routes read: `read` alone
 * answers for a name that isn't there, which would make a typo look like a video with nothing said about it.
 */
export async function of(io: CompositionFolders, name: string): Promise<CompositionDelivery> {
  await io.record(name);
  return read(io, name);
}

/** What the file holds, or an empty delivery; anything missing from an older file reads as empty. A name with no composition reads as empty too: `of` is what answers for one. */
export async function read(io: CompositionFolders, name: string): Promise<CompositionDelivery> {
  const file = await io.store.readJson<DeliveryFile>(io.rel(name, FILE));
  const kept = file?.delivery;
  if (!kept) return EMPTY;
  return {
    title: typeof kept.title === "string" ? kept.title : "",
    description: typeof kept.description === "string" ? kept.description : "",
    tags: Array.isArray(kept.tags) ? kept.tags.filter((t): t is string => typeof t === "string") : [],
    record: typeof kept.record === "string" ? kept.record : "",
    fields: Array.isArray(kept.fields) ? kept.fields.filter((f): f is DeliveryField => !!f && typeof f.key === "string" && typeof f.value === "string") : [],
    destinations: Array.isArray(kept.destinations) ? kept.destinations.filter((d): d is DeliveryDestination => DESTINATIONS.includes(d)) : [],
    ships: kept.ships && typeof kept.ships === "object" ? Object.fromEntries(Object.entries(kept.ships).filter(([f, r]) => FORMAT.test(f) && typeof r === "string" && RENDER.test(r))) : {},
    formats: formatsOf(kept.formats),
    madeForKids: kept.madeForKids === true,
    categoryId: typeof kept.categoryId === "string" && CATEGORY.test(kept.categoryId) ? kept.categoryId : DEFAULT_CATEGORY,
    sent: Array.isArray(kept.sent) ? kept.sent.map(sentVideo).filter((v): v is SentVideo => v !== null) : [],
    updatedAt: typeof kept.updatedAt === "string" ? kept.updatedAt : null,
  };
}

/** What a format says of its own, from what the file holds: the three fields, whatever was left out of an older file empty. */
function formatsOf(kept: unknown): Record<string, DeliveryMetadata> {
  if (!kept || typeof kept !== "object") return {};
  return Object.fromEntries(
    Object.entries(kept)
      .filter(([f, m]) => FORMAT.test(f) && !!m && typeof m === "object")
      .map(([f, m]: [string, Partial<DeliveryMetadata>]) => [
        f,
        { title: typeof m.title === "string" ? m.title : "", description: typeof m.description === "string" ? m.description : "", tags: Array.isArray(m.tags) ? m.tags.filter((t): t is string => typeof t === "string") : [] },
      ]),
  );
}

/** A sent video as the record holds it, or null for something that isn't one. */
function sentVideo(v: unknown): SentVideo | null {
  const s = v as Partial<SentVideo> | null;
  if (!s || typeof s !== "object") return null;
  const { destination, format, render, videoId, url, at } = s;
  if (!DESTINATIONS.includes(destination as DeliveryDestination) || typeof format !== "string" || !FORMAT.test(format) || typeof render !== "string" || !RENDER.test(render)) return null;
  if (typeof videoId !== "string" || videoId === "" || typeof url !== "string" || typeof at !== "string") return null;
  return { destination: destination as DeliveryDestination, format, render, videoId, url, at };
}

/** Comma-separated or already a list, into tags: trimmed, empties and repeats dropped. */
export const tagsOf = (tags: readonly string[]): string[] => [...new Set(tags.map((t) => t.trim()).filter(Boolean))];

function text(value: unknown, what: string, max = MAX_TEXT): string {
  if (typeof value !== "string") throw bad(`${what} is text.`);
  if (value.length > max) throw bad(`${what} is at most ${max} characters.`);
  return value.trim();
}

/** A tag list as the shared set keeps it, with the same caps. */
function tagList(value: unknown): string[] {
  if (!Array.isArray(value)) throw bad("Tags are a list.");
  const tags = tagsOf(value.map((t) => text(t, "A tag", 50)));
  if (tags.length > MAX_TAGS) throw bad(`A composition keeps at most ${MAX_TAGS} tags.`);
  return tags;
}

/** Why `edit` can't be kept, or the delivery it makes of `was`. */
export function withEdit(was: CompositionDelivery, edit: CompositionDeliveryEdit): CompositionDelivery {
  const next: CompositionDelivery = { ...was, tags: [...was.tags], fields: was.fields.map((f) => ({ ...f })), destinations: [...was.destinations], ships: { ...was.ships }, formats: Object.fromEntries(Object.entries(was.formats).map(([f, m]) => [f, { ...m, tags: [...m.tags] }])), sent: was.sent.map((v) => ({ ...v })) };
  if (edit.title !== undefined) next.title = text(edit.title, "A title", 200);
  if (edit.description !== undefined) next.description = text(edit.description, "A description");
  if (edit.record !== undefined) next.record = text(edit.record, "A CRM record", 500);
  if (edit.tags !== undefined) next.tags = tagList(edit.tags);
  if (edit.fields !== undefined) {
    if (!Array.isArray(edit.fields)) throw bad("Fields are a list.");
    if (edit.fields.length > MAX_FIELDS) throw bad(`A composition keeps at most ${MAX_FIELDS} fields.`);
    next.fields = edit.fields.map((f) => ({ key: text(f?.key, "A field's key", 64), value: text(f?.value, "A field's value", 500) })).filter((f) => f.key !== "");
  }
  if (edit.destinations !== undefined) {
    if (!Array.isArray(edit.destinations)) throw bad("Destinations are a list.");
    for (const d of edit.destinations) if (!DESTINATIONS.includes(d)) throw bad(`"${String(d)}" isn't a destination: ${DESTINATIONS.join(", ")}.`);
    next.destinations = [...new Set(edit.destinations)];
  }
  if (edit.ships !== undefined) {
    if (!edit.ships || typeof edit.ships !== "object") throw bad("What ships is a format to a render, or null.");
    for (const [format, render] of Object.entries(edit.ships)) {
      if (!FORMAT.test(format)) throw bad(`"${format}" isn't a format.`);
      if (render === null) delete next.ships[format];
      else if (typeof render === "string" && RENDER.test(render)) next.ships[format] = render;
      else throw bad(`"${String(render)}" isn't a render of ${format}: a render's own name, or null to ship none.`);
    }
  }
  if (edit.formats !== undefined) {
    if (!edit.formats || typeof edit.formats !== "object") throw bad("What a format says is a format to its title, description and tags, or null.");
    for (const [format, said] of Object.entries(edit.formats)) {
      if (!FORMAT.test(format)) throw bad(`"${format}" isn't a format.`);
      if (said === null) {
        delete next.formats[format];
        continue;
      }
      if (typeof said !== "object" || Array.isArray(said)) throw bad(`What ${format} says is its title, description and tags, or null to say it the shared way.`);
      // A format's entry is only what was named on top of what it said before, as the shared set is.
      const own = next.formats[format] ?? { title: "", description: "", tags: [] };
      next.formats[format] = {
        title: said.title !== undefined ? text(said.title, "A title", 200) : own.title,
        description: said.description !== undefined ? text(said.description, "A description") : own.description,
        tags: said.tags !== undefined ? tagList(said.tags) : own.tags,
      };
    }
  }
  if (edit.madeForKids !== undefined) {
    if (typeof edit.madeForKids !== "boolean") throw bad("Made for kids is yes or no.");
    next.madeForKids = edit.madeForKids;
  }
  if (edit.categoryId !== undefined) {
    if (typeof edit.categoryId !== "string" || !CATEGORY.test(edit.categoryId)) throw bad(`"${String(edit.categoryId)}" isn't a category: its number, as YouTube numbers them.`);
    next.categoryId = edit.categoryId;
  }
  return next;
}

/**
 * What a format goes out with: its own title, description and tags where it says them, the shared ones where it
 * doesn't, and the composition's own title and about where neither does. Each is settled apart, so a 9:16 that
 * words only its title still goes out with the shared description.
 */
export function metadataFor(delivery: CompositionDelivery, format: string, fallbackTitle: string, fallbackAbout: string): DeliveryMetadata {
  const own = delivery.formats[format];
  return {
    title: own?.title || delivery.title || fallbackTitle,
    description: own?.description || delivery.description || fallbackAbout,
    tags: own?.tags.length ? [...own.tags] : [...delivery.tags],
  };
}

/**
 * What the file holds as `sent`, exactly as written. `read` shows only the entries it recognises, so a file
 * written back from what `read` returned would lose any it doesn't: one edited by hand, or written by a later
 * version that knows another destination. Each is the record of a video that is live at its destination, and
 * dropping it drops the only link back to it, so the writers carry these through untouched.
 */
async function keptSent(io: CompositionFolders, name: string): Promise<unknown[]> {
  const sent = (await io.store.readJson<DeliveryFile>(io.rel(name, FILE)))?.delivery?.sent;
  return Array.isArray(sent) ? sent : [];
}

/** Writes what is named, leaving the rest as it was; the composition must be there. */
export function set(io: CompositionFolders, name: string, edit: CompositionDeliveryEdit): Promise<CompositionDelivery> {
  return io.one(name, async () => {
    await io.record(name);
    const next = withEdit(await read(io, name), edit);
    next.updatedAt = new Date().toISOString();
    await io.store.writeJson(io.rel(name, FILE), { version: 1, delivery: { ...next, sent: await keptSent(io, name) } } as DeliveryFile);
    return next;
  });
}

/**
 * Adds videos to what has been sent; the composition must be there. The only writer of `sent`, and it never
 * replaces: a video sent a second time leaves the first one up at its destination, and the link here is the only
 * way back to it. Nothing is added unless every video is one, so a half-written batch can't leave the first
 * of them recorded and the rest lost.
 */
export function appendSent(io: CompositionFolders, name: string, videos: SentVideo[]): Promise<CompositionDelivery> {
  return io.one(name, async () => {
    await io.record(name);
    const sent = videos.map(sentVideo);
    if (sent.some((v) => v === null)) throw bad("A sent video is a destination, a format, a render, the destination's id for it, its address and when it was sent.");
    const was = await read(io, name);
    if (sent.length === 0) return was;
    const next: CompositionDelivery = { ...was, sent: [...was.sent, ...(sent as SentVideo[])], updatedAt: new Date().toISOString() };
    await io.store.writeJson(io.rel(name, FILE), { version: 1, delivery: { ...next, sent: [...(await keptSent(io, name)), ...sent] } } as DeliveryFile);
    return next;
  });
}
