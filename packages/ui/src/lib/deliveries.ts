import { ApiError, explain, unreachable } from "./api";
import type { CompositionDelivery, ConnectionStatus, Connections, DeliveryDestination, DeliveryMetadata, SentVideo } from "@homestudio/contract/api";

/**
 * Deliveries, as a shell: what a composition goes out as, and which of its renders goes. The metadata belongs to
 * the video, not to a take of it (HomeStudio#118): it is written once, on the composition, and the engine keeps it
 * in the composition's folder (`delivery.json`). What is per format is only which take ships, because a 9:16 and a
 * 16:9 are different cuts of the same video. Nothing here sends anything, and nothing here knows whether a destination
 * is connected: only the engine holds the accounts, so that is asked of it (`api.connections`) and never written down.
 * What the words below say of a send is only what the owner is asked before it, and what the engine answered after.
 */

export type DestinationId = DeliveryDestination;

export interface Destination {
  id: DestinationId;
  name: string;
  /** What it is for, in a few words. */
  purpose: string;
  /** Whether a public post waits for someone to approve it before it goes out. YouTube's is gone: the owner's decision is that Send publishes. */
  approval: boolean;
}

/** The destinations the screens list; a plug-in adds its own row (lib/extensions.ts). */
export const DESTINATIONS: Destination[] = [
  { id: "youtube", name: "YouTube", purpose: "Public uploads", approval: false },
  { id: "tiktok", name: "TikTok", purpose: "Public uploads", approval: true },
];

/**
 * The destinations a configuration offers (752), in DESTINATIONS' order; one that names none offers every one. `simple` (`useOwnerTools`)
 * leaves out YouTube (756): sending to it needs the owner's own Google keys, and a comedian uploads on YouTube's page instead.
 */
export const destinationsOffered = (offered: readonly DestinationId[] | undefined, simple = false): readonly Destination[] =>
  DESTINATIONS.filter((d) => (!offered || offered.includes(d.id)) && !(simple && d.id === "youtube"));

/**
 * What YouTube's row says of its connection, for the owner only: `destinationsOffered` leaves the row out for a comedian. Without credentials the studio names the two variables, because
 * that is the one state the owner mends outside the studio and a bare "not connected" would send them to a Connect
 * button that cannot work.
 */
export function destinationWord(state: ConnectionStatus["state"], account?: string): string {
  if (state === "no-credentials") return "No OAuth client: set HOMESTUDIO_YOUTUBE_CLIENT_ID and HOMESTUDIO_YOUTUBE_CLIENT_SECRET in .env, then restart the engine";
  if (state === "disconnected") return "Not connected";
  return account ? `Connected as ${account}` : "Connected";
}

/**
 * What the owner's answer about the audit means for what they send. The engine can't ask Google, so this is only as
 * true as the box: it is worded as what happens, not as a fact about the project.
 */
export const auditWord = (audited: boolean): string =>
  audited ? "Uploads go up with the privacy they ask for." : "Uploads land private until Google has audited this project; you make them public in YouTube Studio.";

/**
 * What the last answer of `GET /api/connections` may be believed as. A failed refetch leaves the query holding the
 * answer before it, and that answer can say "disconnected" about a token file that has since become unreadable: the
 * very state the engine reports as an error so that nobody connects over it. So a query in error shows nothing it held.
 */
export const connectionsShown = (query: { data?: Connections; isError: boolean }): Connections | undefined => (query.isError ? undefined : query.data);

/** How many destinations the engine holds an account for. A destination with no connection to ask about yet (TikTok) counts as none. */
export const connectedCount = (connections: Connections): number => Object.values(connections).filter((c) => c?.state === "connected").length;

/** What a disconnect leaves for the owner to do: the engine forgets the account even when Google could not be asked to withdraw the grant. */
export const disconnectedWord = (revoked: boolean): string =>
  revoked ? "Disconnected." : "Disconnected here, but Google could not be asked to withdraw the grant: remove HomeStudio under your Google account's third-party access.";

/** Where one composition stands with one destination. */
export type DeliveryState = "not-sent" | "queued" | "published" | "failed";

export const DELIVERY_WORD: Record<DeliveryState, string> = {
  "not-sent": "Not sent",
  queued: "Queued",
  published: "Published",
  failed: "Failed",
};

/** Where a composition stands with a destination. Always "not sent" until the engine records deliveries. */
export const deliveryState = (_composition: string, _destination: DestinationId): DeliveryState => "not-sent";

/** Comma-separated words into tags: trimmed, empties and repeats dropped. */
export const tagsOf = (text: string): string[] => [...new Set(text.split(",").map((t) => t.trim()).filter(Boolean))];

/** The delivery a composition with none reads as, so the panel has something to draw before the engine answers. */
export const EMPTY_DELIVERY: CompositionDelivery = { title: "", description: "", tags: [], record: "", fields: [], destinations: [], ships: {}, formats: {}, madeForKids: false, categoryId: "28", sent: [], updatedAt: null };

/** A format's id as people say it: `9x16` is 9:16. */
export const formatLabel = (id: string): string => id.replace("x", ":");

/** Whether a set of words says anything: blank space is what an empty field holds, and the shared words stand in for it. */
const says = (words: Pick<DeliveryMetadata, "title" | "description" | "tags">): boolean => Boolean(words.title.trim() || words.description.trim() || words.tags.length > 0);

/**
 * The formats the form has a section for: the ones "Write it for me" writes for (`writtenFormats`), so that every
 * set it leaves behind is one the owner can see and change, and the warning never names words that are not on
 * screen. An override left on a format outside that list is not a row; it stays in the delivery until that format
 * is written for or ships again.
 */
export function formatRows(delivery: Pick<CompositionDelivery, "formats">, formats: readonly string[]): { format: string; overridden: boolean }[] {
  return formats.map((format) => ({ format, overridden: delivery.formats[format] !== undefined && says(delivery.formats[format]) }));
}

/** Not every category YouTube has, but every one a video of the owner's can be filed under and the Data API takes. */
export const CATEGORIES: readonly { id: string; name: string }[] = [
  { id: "28", name: "Science & Technology" },
  { id: "20", name: "Gaming" },
  { id: "1", name: "Film & Animation" },
  { id: "2", name: "Autos & Vehicles" },
  { id: "10", name: "Music" },
  { id: "15", name: "Pets & Animals" },
  { id: "17", name: "Sports" },
  { id: "19", name: "Travel & Events" },
  { id: "22", name: "People & Blogs" },
  { id: "23", name: "Comedy" },
  { id: "24", name: "Entertainment" },
  { id: "25", name: "News & Politics" },
  { id: "26", name: "Howto & Style" },
  { id: "27", name: "Education" },
  { id: "29", name: "Nonprofits & Activism" },
];

/**
 * The select's options. A category the list does not know can still be saved (the API takes any id), and a select
 * without it would show the first option while the delivery holds another, so it is kept as an option of its own.
 */
export function categoryOptions(current: string): { id: string; name: string }[] {
  return CATEGORIES.some((c) => c.id === current) ? [...CATEGORIES] : [...CATEGORIES, { id: current, name: `Category ${current}` }];
}

/**
 * The formats "Write it for me" writes for, which the engine decides the same way: the ones that ship, and while
 * none does, every format the composition has, so a video can be written about before it is rendered.
 */
export function writtenFormats(ships: Record<string, string>, available: readonly string[]): string[] {
  const shipping = Object.keys(ships);
  return shipping.length > 0 ? shipping : [...available];
}

/**
 * What "Write it for me" would replace, said in words, or null where the owner has written nothing and there is
 * nothing to lose. A delivery is outside the composition's edit history, so Undo cannot bring the words back, and
 * a description typed by hand is not something to take on a button's say-so. A format counts only where the
 * write reaches it: an override on a format the engine will not write for is safe.
 */
export function overwriteWarning(delivery: CompositionDelivery, written: readonly string[]): string | null {
  const shared = [delivery.title.trim() && "title", delivery.description.trim() && "description", delivery.tags.length > 0 && "tags"].filter(Boolean);
  const own = written.filter((f) => delivery.formats[f] !== undefined && says(delivery.formats[f]!)).map(formatLabel);
  if (shared.length === 0 && own.length === 0) return null;
  const parts = [
    shared.length > 0 && `the ${list(shared as string[])} written for the video`,
    own.length > 0 && `what ${list(own)} ${own.length === 1 ? "says" : "say"} of its own`,
  ].filter(Boolean);
  return `This replaces ${parts.join(" and ")}. A delivery has no undo, so nothing will bring it back.`;
}

/** "a", "a and b", "a, b and c". */
const list = (items: string[]): string => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`);

/** Why a write failed, in the engine's words, and that the delivery stands as it was: a turn that fails writes nothing. */
export const writeFailedWord = (reason: string): string => `${reason.replace(/[.\s]+$/, "")}. Nothing was changed.`;

/**
 * What the owner must answer before "Write it for me" runs, or null where it may run unasked. A field commits when
 * it is left, and the delivery the form reads only changes when that save comes back, so for that moment the form
 * does not know what the owner has just typed. Clicking the button is what leaves the field, so the very case the
 * warning exists for lands in that moment: while a save is out, the write waits for a yes whatever the form shows.
 */
export function writeWarning(delivery: CompositionDelivery, written: readonly string[], saving: boolean): string | null {
  return overwriteWarning(delivery, written) ?? (saving ? "This replaces what you have just written, which is still being saved. A delivery has no undo, so nothing will bring it back." : null);
}

/**
 * The formats a send would put up: every one that has a take picked to ship, in a fixed order. They are named in the
 * request rather than left to the engine's "all that ship", so that the send is the one the owner was asked about
 * even if a pick changes in the exports panel between the question and the yes.
 */
export const sendFormats = (delivery: Pick<CompositionDelivery, "ships">): string[] => Object.keys(delivery.ships).sort();

/** The words a video would go out under, settled as the engine settles them (`metadataFor`): the format's own title, else the shared one, else the composition's. */
const titleFor = (delivery: CompositionDelivery, format: string, fallbackTitle: string): string => (delivery.formats[format]?.title || delivery.title || fallbackTitle).trim();

/** What YouTube has been sent already, newest first; a tie goes to the later entry of the file, which is the one that was appended last. */
export function sentTo(delivery: Pick<CompositionDelivery, "sent">, destination: DestinationId): SentVideo[] {
  const time = (v: SentVideo) => (Number.isNaN(Date.parse(v.at)) ? 0 : Date.parse(v.at));
  return delivery.sent
    .map((video, index) => ({ video, index }))
    .filter(({ video }) => video.destination === destination)
    .sort((a, b) => time(b.video) - time(a.video) || b.index - a.index)
    .map(({ video }) => video);
}

/** The copy of a take that is already up on YouTube, if one is: the engine refuses to send the same take again unless told to. */
export const alreadySentTo = (delivery: Pick<CompositionDelivery, "sent">, format: string, render: string): SentVideo | undefined =>
  sentTo(delivery, "youtube").find((v) => v.format === format && v.render === render);

/** When a video went up, for people; a stamp the page cannot read is shown as it is written rather than as "Invalid Date". */
export const whenWord = (at: string): string => (Number.isNaN(Date.parse(at)) ? at : new Date(at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }));

/**
 * What Send must tell the owner before it sends, because a send posts to their real channel under their name and
 * cannot be taken back from here: which formats, which take of each, under which title, and where it will land.
 * Where the privacy is concerned it says what the owner's own answer about the audit makes of it, in words that
 * promise nothing about public: the engine reports what YouTube actually did once it is done.
 */
export function sendSays(delivery: CompositionDelivery, formats: readonly string[], connection: ConnectionStatus, fallbackTitle: string): string {
  const going = formats.filter((f) => delivery.ships[f] !== undefined);
  if (going.length === 0) return "Nothing is picked to ship, so there is nothing to send.";
  const lines = going.map((format) => {
    const render = delivery.ships[format]!;
    const title = titleFor(delivery, format, fallbackTitle);
    return `${formatLabel(format)}: take ${render}, ${title ? `as "${title}"` : "without a title"}`;
  });
  const again = going.flatMap((format) => {
    const was = alreadySentTo(delivery, format, delivery.ships[format]!);
    return was ? [`${formatLabel(format)}'s take ${was.render} is already up (${was.url}, sent ${whenWord(was.at)}). That one stays where it is and this puts a second copy beside it.`] : [];
  });
  const landing =
    connection.audited === true
      ? "They go up on your channel asking to be public, where anyone can watch them."
      : "They will land private, because Google has not audited this project: you publish them on YouTube in YouTube Studio.";
  return [`Send to YouTube${connection.account ? ` as ${connection.account}` : ""}:`, ...lines, ...again, landing, "This posts to your channel, and a video cannot be taken back from here."].join("\n");
}

/** What YouTube made of a video's privacy, in its word: the one claim about who can watch it that is not the owner's or the request's. */
export function privacyWord(privacy: string | null | undefined): string {
  if (privacy === "public") return "YouTube made it public.";
  if (privacy === "private") return "YouTube made it private: publish it in YouTube Studio when you want it seen.";
  if (privacy === "unlisted") return "YouTube made it unlisted: anyone with the link can watch it.";
  return typeof privacy === "string" && privacy ? `YouTube made it ${privacy}.` : "YouTube did not say who can watch it: check it in YouTube Studio.";
}

/**
 * A stored address as something to link to, or null where it is not safe to. The contract keeps `SentVideo.url` as
 * any string, and a `delivery.json` edited by hand could put `javascript:` there; the engine builds it from the id,
 * but this is the only place those addresses become links, so only https is followed. The caller shows the text
 * as it is where this answers null.
 */
export function safeLink(url: string): string | null {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" ? parsed.href : null;
  } catch {
    return null;
  }
}

/**
 * What a send says when the page lost the engine before it answered, which is not a refusal: the engine goes on
 * sending after the page is gone, so nobody knows yet what went up, and sending again could put every video up
 * twice. The list of what was sent is the engine's record and is read again.
 */
export const SEND_LOST_WORD =
  "The page lost the engine before it answered, so it is not known whether anything went up. The engine goes on sending without the page: look at what is listed as sent below and at your channel in YouTube Studio before sending again.";

/**
 * What a failed send says. A request that never got its answer is not a refusal (`SEND_LOST_WORD`). An answer says
 * the send left nothing on the channel only when the engine says so (`leftNothingUp`): the sentence is the engine's
 * to license, never the page's to infer, because the engine's own message for an upload cut off tells the owner to
 * look for a half-made video and the two must not contradict. Where it does not say, the engine's message stands alone.
 */
export function sendFailedWord(error: unknown): string {
  if (unreachable(error)) return SEND_LOST_WORD;
  const reason = explain(error).detail;
  return error instanceof ApiError && error.leftNothingUp ? `${reason.trim()} Nothing was uploaded except any video this message names.` : reason;
}
