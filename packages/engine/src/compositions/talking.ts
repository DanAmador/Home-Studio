import type { Span } from "@homestudio/contract/tracks";

/**
 * Who is talking, as camera keys (prep-recipes#171, #172). A recording's speakers (a segments track of who spoke when, S1 and
 * on) and its people (a regions track of who is on stage, P1 and on) are made apart; this joins them. A speaker is linked to
 * the person they are when the owner said so (`LabelEdit.link`), or a module did (`parameters.speakers` of the regions track),
 * and otherwise by the rule 170 found: a person on stage alone is the one who is talking, so the speaker whose talk time falls
 * most inside the time a person was alone is that person. Each person and each speaker is linked once. A speaker whose talk
 * hardly falls where anyone was alone (the audience's voices, a second person who is never on stage alone) is linked to
 * nobody, and Auto holds the framing on whoever it was on before. Pure.
 */

/** The people on stage when, as the rows of a regions track say it: the seconds each person was the only one on stage. */
export function aloneOnStage(rows: { frame: number; regions?: unknown }[], fps: number, sampleFps: number): Map<string, [number, number][]> {
  const alone = new Map<string, [number, number][]>();
  const longest = 2 / (sampleFps > 0 ? sampleFps : fps);
  const sorted = [...rows].sort((a, b) => a.frame - b.frame);
  for (let i = 0; i < sorted.length; i++) {
    const on = Object.entries((sorted[i]!.regions ?? {}) as Record<string, unknown>).filter(([, box]) => !!box).map(([name]) => name);
    if (on.length !== 1) continue;
    const from = sorted[i]!.frame / fps;
    // A row speaks until the next one; the last, and one a long gap before the next, for a sample.
    const next = i + 1 < sorted.length ? sorted[i + 1]!.frame / fps : from + 1 / (sampleFps > 0 ? sampleFps : fps);
    const to = from + Math.min(Math.max(next - from, 0), longest);
    const spans = alone.get(on[0]!) ?? [];
    const last = spans[spans.length - 1];
    if (last && from - last[1] < 1e-6) last[1] = to;
    else spans.push([from, to]);
    alone.set(on[0]!, spans);
  }
  return alone;
}

/** Seconds two sorted lists of spans share. */
function shared(a: [number, number][], b: [number, number][]): number {
  let i = 0;
  let j = 0;
  let total = 0;
  while (i < a.length && j < b.length) {
    total += Math.max(0, Math.min(a[i]![1], b[j]![1]) - Math.max(a[i]![0], b[j]![0]));
    if (a[i]![1] < b[j]![1]) i++;
    else j++;
  }
  return total;
}

export interface SpeakerLinkOptions {
  /** A speaker is linked only when at least this much of their talk falls where the person was alone, seconds. */
  minSeconds?: number;
  /** ... and at least this share of their talk does. */
  minShare?: number;
}

/** A segment of someone speaking: when, and who (a speaker id, or `room`). */
export interface Spoken {
  start: number;
  end: number;
  label: string;
}

/**
 * The speakers linked to the people on stage by the time a person was alone: each pair's score is the seconds the speaker talked
 * while that person was the only one on stage; the best pairs are taken first, each person and each speaker once. Returns the
 * link as the module writes it, speaker id to region name (`{ S1: "P1" }`), for the speakers still free (`speakers` that are
 * linked already, and the people they are linked to, are left out by the caller).
 */
export function speakerLinks(speakers: Spoken[], film: { fps: number; parameters?: Record<string, unknown>; rows: { frame: number; regions?: unknown }[] }, free: { speakers: string[]; people: string[] }, opts: SpeakerLinkOptions = {}): Record<string, string> {
  const minSeconds = opts.minSeconds ?? 5;
  const minShare = opts.minShare ?? 0.2;
  const sampleFps = Number(film.parameters?.sampleFps);
  const alone = aloneOnStage(film.rows, film.fps > 0 ? film.fps : 30, Number.isFinite(sampleFps) ? sampleFps : 0);
  const talk = new Map<string, [number, number][]>();
  for (const s of [...speakers].sort((a, b) => a.start - b.start)) {
    if (!free.speakers.includes(s.label) || s.end <= s.start) continue;
    talk.set(s.label, [...(talk.get(s.label) ?? []), [s.start, s.end]]);
  }
  const pairs: { speaker: string; person: string; seconds: number; share: number }[] = [];
  for (const [speaker, spans] of talk) {
    const total = spans.reduce((n, [a, b]) => n + b - a, 0);
    for (const person of free.people) {
      const seconds = shared(spans, alone.get(person) ?? []);
      if (seconds >= minSeconds && seconds / total >= minShare) pairs.push({ speaker, person, seconds, share: seconds / total });
    }
  }
  // Longest shared time first; on a tie the one the speaker's talk falls more in, then by name so it is the same every time.
  pairs.sort((a, b) => b.seconds - a.seconds || b.share - a.share || a.speaker.localeCompare(b.speaker) || a.person.localeCompare(b.person));
  const out: Record<string, string> = {};
  const taken = new Set<string>();
  for (const p of pairs) {
    if (out[p.speaker] !== undefined || taken.has(p.person)) continue;
    out[p.speaker] = p.person;
    taken.add(p.person);
  }
  return out;
}

/**
 * The speakers the alone-on-stage rule left free, linked by elimination (two-new-shows 413): a speaker who talks, for most of their
 * talk, while exactly one of the people on stage is linked to nobody, is that person. That is the second of a duo, who is never on
 * stage alone. Several speakers may be linked to one person this way: the speakers module splits a voice it hears in two rooms of
 * sound. `free.people` are the people linked to nobody yet, `free.speakers` the speakers; answers the new links only.
 */
export function eliminationLinks(speakers: Spoken[], film: { fps: number; parameters?: Record<string, unknown>; rows: { frame: number; regions?: unknown }[] }, free: { speakers: string[]; people: string[] }, opts: SpeakerLinkOptions = {}): Record<string, string> {
  const minSeconds = opts.minSeconds ?? 5;
  const minShare = opts.minShare ?? 0.8;
  const fps = film.fps > 0 ? film.fps : 30;
  const sampleFps = Number(film.parameters?.sampleFps);
  const longest = 2 / (Number.isFinite(sampleFps) && sampleFps > 0 ? sampleFps : fps);
  // Each row's stretch, and the one person on stage then who is linked to nobody, if exactly one is.
  const rows = [...film.rows].sort((a, b) => a.frame - b.frame);
  const lone: { from: number; to: number; person: string }[] = [];
  rows.forEach((row, i) => {
    const on = Object.entries((row.regions ?? {}) as Record<string, unknown>).filter(([, box]) => !!box).map(([name]) => name);
    const open = on.filter((p) => free.people.includes(p));
    if (open.length !== 1) return;
    const from = row.frame / fps;
    const next = i + 1 < rows.length ? rows[i + 1]!.frame / fps : from + longest / 2;
    lone.push({ from, to: from + Math.min(Math.max(next - from, 0), longest), person: open[0]! });
  });
  const out: Record<string, string> = {};
  for (const speaker of free.speakers) {
    const talk = speakers.filter((s) => s.label === speaker && s.end > s.start);
    const total = talk.reduce((n, s) => n + s.end - s.start, 0);
    if (total <= 0) continue;
    const by = new Map<string, number>();
    for (const s of talk) for (const l of lone) by.set(l.person, (by.get(l.person) ?? 0) + Math.max(0, Math.min(s.end, l.to) - Math.max(s.start, l.from)));
    const best = [...by].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
    if (best && best[1] >= minSeconds && best[1] / total >= minShare) out[speaker] = best[0];
  }
  return out;
}

/** The spans of talk that name a person: each segment of a linked speaker, as a span labelled with the person, in time order. */
export function talkingSpans(speakers: Spoken[], links: Record<string, string>): Span[] {
  return speakers
    .filter((s) => links[s.label] !== undefined && s.end > s.start)
    .map((s): Span => ({ start: s.start, end: s.end, label: links[s.label]! }))
    .sort((a, b) => a.start - b.start || a.end - b.end);
}

const r3 = (n: number) => Math.round(n * 1000) / 1000;

/**
 * A `cam` text (`12.4:P1+30.02:P2`: from clip second 12.4 on, frame P1, from 30.02 on, P2) from who is talking: a key on each
 * change of the person talking, none while it is the same one, and none for a stretch shorter than `minSeconds` (a laugh, an
 * aside), which would whip the framing about for nothing. The first key is where the first of them talks. Empty when nobody is
 * linked, which `camKeys` reads as no key at all.
 */
export function talkingKeys(spans: Span[], minSeconds = 1): string {
  const keys: string[] = [];
  let on: string | null = null;
  for (const s of [...spans].sort((a, b) => a.start - b.start || a.end - b.end)) {
    if (!s.label || s.end - s.start < minSeconds - 1e-9 || s.label === on) continue;
    keys.push(`${r3(s.start)}:${s.label}`);
    on = s.label;
  }
  return keys.join("+");
}
