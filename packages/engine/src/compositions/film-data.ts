import { readFile } from "node:fs/promises";
import path from "node:path";
import type { LabelView } from "@homestudio/contract/tracks";
import { shotFile } from "../shots";
import { loadTracks, META } from "../tracks/body";
import { emptyEdits, readEdits } from "../tracks/edits";
import { readTracks } from "../tracks/reader";
import type { FilmData, Row } from "./auto-frame";
import type { FilmRef } from "./footage-src";
import type { CompositionFolders } from "./record";
import { eliminationLinks, speakerLinks, talkingKeys, talkingSpans, type Spoken } from "./talking";

/** A film's picture size, fps, parameters and data track by what a footage element's src names (`filmRefOf`); null where there is none. */
export type FilmLookup = (film: FilmRef) => Promise<FilmData | null>;

/** A recording's film and the people in it as the owner names them: each region's id, name and the speaker it is linked to (`LabelEdit`s laid over the module's `parameters.speakers`). */
export interface FilmReads {
  film: FilmLookup;
  /** The regions of a recording's people track with the owner's names and links; none for a recording with no people track. */
  names(recording: string): Promise<LabelView[]>;
}

/**
 * The films a build reads, each read once per caller (a build reads each film once). A producer's shot is its manifest's
 * picture size, fps and parameters and its data track, null without either. A library recording (ticket 171) is its regions track
 * as the tracks reader loads it from `.meta/` beside the recording (the people module's FilmData, whose rows are a few a second and
 * whose parameters say `sampleFps` and `frames`), null without one, so Auto leaves a recording nothing has prepped as it is.
 */
export function filmData(io: CompositionFolders): FilmLookup {
  return filmReads(io).film;
}

/** `filmData` and the names of a recording's people, which share what they read: a build or a framing list reads each recording once. */
export function filmReads(io: CompositionFolders): FilmReads {
  const read = new Map<string, Promise<FilmData | null>>();
  const people = new Map<string, Promise<{ film: FilmData; names: LabelView[] } | null>>();
  const json = async (file: string | null) => (file ? readFile(file, "utf8").then((t) => JSON.parse(t) as unknown, () => null) : null);
  const shot = async (producer: string, name: string): Promise<FilmData | null> => {
    const p = io.producerOf(producer);
    if (!p) return null;
    const [manifest, rows] = await Promise.all([json(await shotFile(p, name, "manifest")), json(await shotFile(p, name, "data"))]);
    if (!manifest || typeof manifest !== "object" || !Array.isArray(rows)) return null;
    const m = manifest as { fps?: unknown; width?: unknown; height?: unknown; parameters?: unknown };
    const width = Number(m.width) || 0;
    const height = Number(m.height) || 0;
    if (!width || !height) return null;
    return { fps: Number(m.fps) || 30, width, height, parameters: m.parameters && typeof m.parameters === "object" ? (m.parameters as Record<string, unknown>) : {}, rows: rows as Row[] };
  };
  /**
   * A recording's people track with the names and links the owner gave its regions (the tracks reader lays their edits over it), and
   * Auto's `cam` from who is talking when the recording has speakers: a speaker's person is the owner's link, else the module's
   * (`parameters.speakers`), else the one whose alone-on-stage time their talk falls in (`speakerLinks`), else the one person on stage
   * linked to nobody while they talk (`eliminationLinks`). The track's own `cam`,
   * where a module wrote one, is left alone.
   */
  const recording = async (rec: string): Promise<{ film: FilmData; names: LabelView[] } | null> => {
    const folder = rec.split("/")[0]!;
    const loaded = await loadTracks(path.join(io.refRoots.library(), folder, META), rec, null);
    // The recording's people track, else the first regions track it has.
    const head = loaded.heads.find((h) => h.kind === "regions" && h.id === "regions") ?? loaded.heads.find((h) => h.kind === "regions" && h.id !== "faces");
    const body = head ? loaded.bodies.get(head.id) : undefined;
    if (!head || body?.kind !== "regions") return null;
    const { data } = body;
    const width = Number(data.width) || 0;
    const height = Number(data.height) || 0;
    if (!width || !height || !Array.isArray(data.rows)) return null;
    const parameters: Record<string, unknown> = data.parameters && typeof data.parameters === "object" ? { ...data.parameters } : {};
    const film: FilmData = { fps: Number(data.fps) || 30, width, height, parameters, rows: data.rows };
    // Each person's face where the who-said step found it (446), in the same picture's pixels: framings go by the face.
    const faces = loaded.bodies.get("faces");
    if (faces?.kind === "regions" && Array.isArray(faces.data.rows) && Number(faces.data.width) === width && Number(faces.data.height) === height) film.faces = faces.data.rows;
    // The owner's edits are the store's: where there is none to read, the module's names and links stand.
    let names: LabelView[] = [];
    try {
      const tracks = readTracks(loaded, await readEdits(io.store, rec).catch(() => emptyEdits(rec)));
      names = tracks.tracks.find((t) => t.id === head.id)?.names ?? [];
      // Who is talking, from the speakers a module made (the owner's edges and names over them).
      const speakers = tracks.tracks.find((t) => t.kind === "segments" && t.made?.capability === "speakers");
      if (speakers?.kind === "segments" && parameters.cam === undefined) {
        const said: Spoken[] = speakers.segments.map((s) => ({ start: s.start, end: s.end, label: s.label }));
        // The link as the module made it or the owner set it on the speaker, then the owner's own on a person, which wins.
        const linked: Record<string, string> = {};
        for (const n of speakers.names) if (n.link) linked[n.id] = n.link;
        // A speaker or a person the owner unlinked on purpose (`link: null`) is linked to nobody.
        const unlinked = new Set(speakers.names.filter((n) => tracks.edits.labels[speakers.id]?.[n.id]?.link === null).map((n) => n.id));
        const unlinkedPeople = new Set<string>();
        for (const [person, edit] of Object.entries(tracks.edits.labels[head.id] ?? {})) {
          if (edit.link === undefined) continue;
          for (const k of Object.keys(linked)) if (linked[k] === person || (edit.link !== null && k === edit.link)) delete linked[k];
          if (edit.link === null) unlinkedPeople.add(person);
          else linked[edit.link] = person;
        }
        const used = new Set(Object.values(linked));
        const present = new Set<string>();
        for (const row of film.rows) for (const [k, v] of Object.entries((row.regions ?? {}) as Record<string, unknown>)) if (v) present.add(k);
        const free = {
          speakers: [...new Set(said.map((s) => s.label))].filter((l) => l !== "room" && linked[l] === undefined && !unlinked.has(l)),
          people: [...present].filter((p) => !used.has(p) && !unlinkedPeople.has(p)).sort(),
        };
        const links = { ...linked, ...speakerLinks(said, film, free) };
        // The second of a duo, never on stage alone, by elimination (413).
        const taken = new Set(Object.values(links));
        Object.assign(links, eliminationLinks(said, film, { speakers: free.speakers.filter((l) => links[l] === undefined), people: free.people.filter((p) => !taken.has(p)) }));
        // One person on stage has nobody to follow in turn: a key would only name them.
        const talk = talkingSpans(said, links);
        const cam = present.size > 1 ? talkingKeys(talk) : "";
        if (cam) parameters.cam = cam;
        if (present.size > 1) film.talk = talk;
      }
    } catch {
      /* a track that won't read leaves the film as it is, without names */
    }
    return { film, names };
  };
  const peopleOf = (rec: string) => {
    if (!people.has(rec)) people.set(rec, recording(rec).catch(() => null));
    return people.get(rec)!;
  };
  return {
    film: (film) => {
      const key = film.kind === "shot" ? `shot:${film.producer}/${film.shot}` : `recording:${film.recording}`;
      if (!read.has(key)) read.set(key, (film.kind === "shot" ? shot(film.producer, film.shot) : peopleOf(film.recording).then((r) => r?.film ?? null)).catch(() => null));
      return read.get(key)!;
    },
    names: async (rec) => (await peopleOf(rec))?.names ?? [],
  };
}
