import type { Transcript } from "@homestudio/contract/api";
import type { EvalTrack, EvalWord, LabelView, NamedTrackQuery, Segment, Track, TrackEdits, TrackHead, TrackSet } from "@homestudio/contract/tracks";
import type { Loaded, LoadedBody } from "./body";
import { editsVersion, relay } from "./edits";

/**
 * A recording's tracks read for the API (HomeStudio map prep-recipes, ticket 160): the index and bodies the runner
 * left in `.meta/`, the owner's edits laid over them, and the `TrackSet` the contract's one evaluator reads. Pure over
 * what `loadTracks` and `readEdits` gave it: a request reads the files, this lays them.
 */

/** What a recording's tracks read as: each track's view, the evaluator's set, and the hashes of what was read. */
export interface TrackRead {
  recording: string;
  seconds: number;
  /** The edits as found again on the bodies as they are now (`relay`): an edit that can't be found is in `lost`. */
  edits: TrackEdits;
  tracks: Track[];
  set: TrackSet;
  /** Track id to body hash, plus "edits" to the edits' version: `QueryAnswer.read`. */
  read: Record<string, string>;
  problems: { track: string; message: string }[];
}

const round3 = (x: number): number => Math.round(x * 1000) / 1000;

type Laid = (Segment & { by: "module" | "owner"; edited?: ("edges" | "title" | "tags")[] })[];

/** A segments track with the owner's edits laid over it: edges, title and tags changed, deleted ones gone, drawn ones added, in time order. */
function laidSegments(track: string, module: Segment[], edits: TrackEdits): Laid {
  const out: Laid = [];
  for (const s of module) {
    const e = edits.segments[track]?.[s.id];
    if (e?.removed) continue;
    if (!e) {
      out.push({ ...s, by: "module" });
      continue;
    }
    const edited: ("edges" | "title" | "tags")[] = [];
    if (e.start !== undefined || e.end !== undefined) edited.push("edges");
    if (e.title !== undefined) edited.push("title");
    if (e.tags !== undefined) edited.push("tags");
    out.push({ ...s, start: e.start ?? s.start, end: e.end ?? s.end, ...(e.title !== undefined ? { title: e.title } : {}), ...(e.tags !== undefined ? { tags: e.tags } : {}), by: "module", ...(edited.length > 0 ? { edited } : {}) });
  }
  for (const s of edits.added[track] ?? []) out.push({ ...s, by: "owner" });
  return out.sort((a, b) => a.start - b.start || a.end - b.end);
}

/** The speaker of each word: the label of the speakers segments it overlaps most, `room` when none does. The transcript on disk is never changed. */
function speakersOf(words: Transcript["words"], segments: Segment[]): EvalWord[] {
  return words.map((w) => {
    const by = new Map<string, number>();
    for (const s of segments) {
      const o = Math.min(w.end, s.end) - Math.max(w.start, s.start);
      if (o > 0) by.set(s.label, (by.get(s.label) ?? 0) + o);
    }
    let speaker = "room";
    let most = 0;
    for (const [label, o] of by) if (o > most) [speaker, most] = [label, o];
    return { id: w.id, text: w.text, start: w.start, end: w.end, speaker };
  });
}

/**
 * The tracks as they read now. `edits` are found again on the bodies first (never written here: a PATCH or a prep run
 * writes the relaid edits), then laid over: names and links on the labels, segments changed, every word given its speaker.
 */
export function readTracks(loaded: Loaded, stored: TrackEdits, recipeQueries: NamedTrackQuery[] = []): TrackRead {
  const edits = relay(loaded, stored);
  const regions = loaded.heads.flatMap((h) => {
    const body = loaded.bodies.get(h.id);
    return body?.kind === "regions" && body.data.parameters?.speakers && typeof body.data.parameters.speakers === "object" ? [Object.entries(body.data.parameters.speakers as Record<string, unknown>)] : [];
  });
  // The module's link, speaker to region (parameters.speakers of a regions track), both ways; the owner's link wins.
  const toRegion = new Map<string, string>();
  const toSpeaker = new Map<string, string>();
  for (const pairs of regions) for (const [k, v] of pairs) if (typeof v === "string") (toRegion.set(k, v), toSpeaker.set(v, k));

  const namesOf = (head: TrackHead): LabelView[] =>
    head.labels.map((id) => {
      const e = edits.labels[head.id]?.[id];
      const made = (head.kind === "regions" ? toSpeaker : head.kind === "segments" ? toRegion : new Map<string, string>()).get(id) ?? null;
      return { id, name: e?.name ?? null, link: e?.link !== undefined ? e.link : made };
    });

  const laid = new Map<string, Laid>();
  for (const h of loaded.heads) {
    const body = loaded.bodies.get(h.id);
    if (body?.kind === "segments") laid.set(h.id, laidSegments(h.id, body.segments, edits));
  }

  const tracks: Track[] = [];
  const set: TrackSet = { seconds: loaded.seconds, tracks: {}, queries: [...edits.queries, ...recipeQueries], saved: edits.params };
  const read: Record<string, string> = {};
  for (const head of loaded.heads) {
    const body = loaded.bodies.get(head.id) as LoadedBody;
    read[head.id] = body.hash;
    const lost = (edits.lost ?? []).filter((l) => l.track === head.id);
    const view = { ...head, ...(lost.length > 0 ? { lost } : {}) };
    let names = namesOf(head);
    let evalTrack: EvalTrack;
    switch (body.kind) {
      case "words": {
        // The speakers a transcript names, else the segments a speakers module made of this recording: no module rewrites the words to name them (HomeStudio#167).
        const speakers = body.transcript.speakers
          ? loaded.heads.find((h) => h.id === body.transcript.speakers)
          : loaded.heads.find((h) => h.kind === "segments" && h.made?.capability === "speakers");
        names = speakers ? namesOf(speakers) : [];
        const words: EvalWord[] = speakers
          ? speakersOf(body.transcript.words, laid.get(speakers.id) ?? [])
          : body.transcript.words.map((w) => ({ id: w.id, text: w.text, start: w.start, end: w.end }));
        const { speakers: _id, ...transcript } = body.transcript;
        tracks.push({ ...view, names, kind: "words", transcript: { ...transcript, ...(speakers ? { speakers: speakers.id, words: transcript.words.map((w, i) => ({ ...w, speaker: words[i]!.speaker })) } : {}) } } as Track);
        evalTrack = { id: head.id, labels: head.labels, names, kind: "words", words };
        break;
      }
      case "curve":
        tracks.push({ ...view, names } as Track);
        evalTrack = { id: head.id, labels: head.labels, names, kind: "curve", hop: (head as { hop: number }).hop, start: (head as { start: number }).start, frames: (head as { frames: number }).frames, bytes: body.bytes };
        break;
      case "events":
        tracks.push({ ...view, names, kind: "events", events: body.events } as Track);
        evalTrack = { id: head.id, labels: head.labels, names, kind: "events", events: body.events };
        break;
      case "segments": {
        const segments = laid.get(head.id)!;
        const labels = [...new Set([...head.labels, ...segments.map((s) => s.label)])];
        names = labels.map((id) => namesOf({ ...head, labels: [id] })[0]!);
        tracks.push({ ...view, labels, names, kind: "segments", segments } as Track);
        evalTrack = { id: head.id, labels, names, kind: "segments", segments };
        break;
      }
      case "regions":
        tracks.push({ ...view, names, kind: "regions", data: body.data } as Track);
        evalTrack = { id: head.id, labels: head.labels, names, kind: "regions", data: body.data };
        break;
    }
    set.tracks[head.id] = evalTrack;
  }
  read.edits = editsVersion(edits);
  return { recording: loaded.recording, seconds: round3(loaded.seconds), edits, tracks, set, read, problems: loaded.problems };
}
