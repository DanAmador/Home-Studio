import type { TranscriptDispute } from "@homestudio/contract/api";

/**
 * English heard by two models (comedy-pass 516): Whisper large-v3 and Parakeet line up word by word, and Whisper's words are kept
 * with Whisper's times. Where the two differ in more than filler, the span is a dispute that Check the words settles by sense:
 * Whisper's words are kept there and Parakeet's reading goes with them. A stretch of `GAP_SECONDS` or more where Parakeet heard
 * words and Whisper heard none gets Parakeet's words put in, a dispute too (`gap`). No word is kept from both. Pure.
 */

type Heard = { text: string; start: number; end: number };
// record.ts's r3, not imported, so this stays a module of its own with nothing behind it.
const r3 = (n: number) => Math.round(n * 1000) / 1000;

/** The shortest stretch Parakeet heard alone whose words are put in. */
export const GAP_SECONDS = 0.6;
/** The most a stretch's last word counts toward `GAP_SECONDS`: Parakeet runs a lone word on over the pause after it (the panel show's "So" for 1.7 s), so one word is never a gap. */
const LONGEST = 0.5;
/** Words that change no sense: one model has them and the other doesn't, and that is no dispute. */
const FILLER = new Set(["uh", "um", "uhm", "umm", "hm", "hmm", "mm", "mhm", "ah", "eh", "er", "erm", "oh", "like"]);
/** Words one model writes joined and the other as two. */
const JOINED: Record<string, string[]> = {
  gonna: ["going", "to"], wanna: ["want", "to"], gotta: ["got", "to"], hafta: ["have", "to"], kinda: ["kind", "of"], sorta: ["sort", "of"], outta: ["out", "of"],
  lemme: ["let", "me"], gimme: ["give", "me"], cannot: ["can", "not"], "can't": ["can", "not"], "won't": ["will", "not"], "ain't": ["is", "not"], "y'all": ["you", "all"], ok: ["okay"], alright: ["all", "right"],
};
const IS = new Set(["it", "that", "there", "here", "what", "who", "where", "he", "she", "how", "this"]);
const ONES = "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(" ");
const TENS = "_ _ twenty thirty forty fifty sixty seventy eighty ninety".split(" ");

/** A number said in words: 0 to 999,999. */
function spoken(n: number): string[] {
  if (n < 20) return [ONES[n]!];
  if (n < 100) return [TENS[Math.floor(n / 10)]!, ...(n % 10 ? [ONES[n % 10]!] : [])];
  if (n < 1000) return [ONES[Math.floor(n / 100)]!, "hundred", ...(n % 100 ? spoken(n % 100) : [])];
  return [...spoken(Math.floor(n / 1000)), "thousand", ...(n % 1000 ? spoken(n % 1000) : [])];
}

/** A word as plain lowercase tokens: punctuation off, a contraction or a joined word split, digits said. */
export function tokensOf(text: string): string[] {
  const t = text.toLowerCase().replace(/[’‘`]/g, "'").replace(/[^\p{L}\p{N}']+/gu, "").replace(/^'+|'+$/g, "");
  if (!t) return [];
  if (JOINED[t]) return JOINED[t]!;
  if (/^\d+$/.test(t)) return Number(t) < 1e6 ? spoken(Number(t)) : [t];
  const m = t.match(/^(.+?)(n't|'m|'re|'ve|'ll|'d|'s)$/);
  if (m) {
    const [, stem, end] = m as unknown as [string, string, string];
    const more = { "n't": "not", "'m": "am", "'re": "are", "'ve": "have", "'ll": "will", "'d": "would", "'s": IS.has(stem) ? "is" : null }[end];
    if (more) return [stem.replace(/'/g, ""), more];
  }
  return [t.replace(/'/g, "")];
}

const keyOf = (w: Heard) => tokensOf(w.text).join(" ");
const filler = (w: Heard) => FILLER.has(keyOf(w));
/** What a run of words says, word by word: filler and a word said twice in a row left out, each word its plain tokens ("gonna" is "going to"). */
function wordsOf(words: Heard[]): string[] {
  const out: string[] = [];
  for (const w of words) if (!filler(w)) for (const t of tokensOf(w.text)) if (out.at(-1) !== t) out.push(t);
  return out;
}
/** What a run of words says, filler and a word said twice in a row left out, spaces too ("twenty-five" is "twenty five"). */
const says = (words: Heard[]): string => wordsOf(words).join("");

/** Two words are the same word only this close in time (start to start): the same text a sentence later is another word. */
const NEAR = 1;

/** The longest run of words two lists share in order (the same `keyOf`, within `NEAR`), as index pairs. */
function common(a: number[], b: number[], same: (i: number, j: number) => boolean): [number, number][] {
  const [n, m] = [a.length, b.length];
  // ponytail: a whole table per block; blocks end at Parakeet's pauses, so one is a few hundred words, not a show.
  const dp = new Uint32Array((n + 1) * (m + 1));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--) dp[i * (m + 1) + j] = same(a[i]!, b[j]!) ? dp[(i + 1) * (m + 1) + j + 1]! + 1 : Math.max(dp[(i + 1) * (m + 1) + j]!, dp[i * (m + 1) + j + 1]!);
  const pairs: [number, number][] = [];
  for (let i = 0, j = 0; i < n && j < m; ) {
    if (same(a[i]!, b[j]!)) pairs.push([a[i++]!, b[j++]!]);
    else if (dp[(i + 1) * (m + 1) + j]! >= dp[i * (m + 1) + j + 1]!) i++;
    else j++;
  }
  return pairs;
}

/** Where Parakeet paused this long (start to start), the two lists are lined up apart: a word and its other reading never sit either side. */
const BLOCK_PAUSE = 1.5;
/** Words of a stretch the two lists don't share that are this far apart (start to start) are two disputes. */
const APART = 1.2;
/**
 * Whisper drops a phrase now and then where Parakeet hears it (516: Juni's set lost 54 real words, "yeah" kept over "there. Only for
 * the weekends. Oh you put it"); Parakeet mishears but seldom makes words up. So where Parakeet's reading has this many more words
 * than Whisper's, Parakeet's words are kept there instead, a dispute still.
 */
export const DROPPED = 3;

/** Two models' words lined up: the kept words, the disputes, and which of the disputes (indexes) kept Parakeet's words, a gap or a split Whisper dropped. */
export type Lined = { words: Heard[]; disputes: TranscriptDispute[]; parakeet: number[] };

export function twoModels(whisper: Heard[], parakeet: Heard[]): Lined {
  const kw = whisper.map(keyOf);
  const kp = parakeet.map(keyOf);
  const same = (i: number, j: number) => kw[i] === kp[j] && Math.abs(whisper[i]!.start - parakeet[j]!.start) <= NEAR;
  // Lined up block by block, each block ending in a pause of Parakeet's.
  const cuts = parakeet.flatMap((p, j) => (j > 0 && p.start - parakeet[j - 1]!.start >= BLOCK_PAUSE ? [p.start - 0.4] : []));
  const anchors: [number, number][] = [];
  let [wi, pj] = [0, 0];
  for (const cut of [...cuts, Infinity]) {
    const a: number[] = [];
    const b: number[] = [];
    for (; wi < whisper.length && whisper[wi]!.start < cut; wi++) if (kw[wi] && !filler(whisper[wi]!)) a.push(wi);
    for (; pj < parakeet.length && parakeet[pj]!.start < cut; pj++) if (kp[pj] && !filler(parakeet[pj]!)) b.push(pj);
    anchors.push(...common(a, b, same));
  }

  // Between two shared words, what each model heard alone, cut where its words are far apart; those that differ in more than filler.
  type Run = { w: Heard[]; p: Heard[]; from: number; to: number };
  const runs: Run[] = [];
  const edges: [number, number][] = [[-1, -1], ...anchors, [whisper.length, parakeet.length]];
  for (let k = 0; k + 1 < edges.length; k++) {
    const [w0, p0] = edges[k]!;
    const [w1, p1] = edges[k + 1]!;
    const both = [...whisper.slice(w0 + 1, w1).map((x) => ({ x, whisper: true })), ...parakeet.slice(p0 + 1, p1).map((x) => ({ x, whisper: false }))].sort((p, q) => p.x.start - q.x.start);
    let run: typeof both = [];
    const settle = () => {
      const w = run.filter((r) => r.whisper).map((r) => r.x);
      const p = run.filter((r) => !r.whisper).map((r) => r.x);
      if (says(w) !== says(p)) runs.push({ w, p, from: run[0]!.x.start, to: run.at(-1)!.x.start });
      run = [];
    };
    for (const r of both) {
      if (run.length > 0 && r.x.start - run.at(-1)!.x.start >= APART) settle();
      run.push(r);
    }
    if (run.length > 0) settle();
  }
  // Runs whose words overlap in time are one dispute: each model's reading of the same stretch.
  runs.sort((p, q) => p.from - q.from);
  const merged: Run[] = [];
  for (const r of runs) {
    const last = merged.at(-1);
    if (last && r.from <= last.to) Object.assign(last, { w: [...last.w, ...r.w], p: [...last.p, ...r.p], to: Math.max(last.to, r.to) });
    else merged.push({ ...r });
  }

  // Parakeet's words go in where Whisper has none, or where Whisper dropped words (DROPPED); else Whisper's words are its reading.
  const inserted: Heard[] = [];
  const dropped = new Set<Heard>();
  const count = (ws: Heard[]) => ws.filter((x) => !filler(x)).flatMap((x) => tokensOf(x.text)).length;
  const found: { kind: "split" | "gap"; w: Heard[]; p: Heard[] }[] = [];
  const order = (ws: Heard[]) => [...new Set(ws)].sort((p, q) => p.start - q.start);
  for (const r of merged) {
    // A word an earlier dispute already took out or put in is not read again.
    const p = order(r.p).filter((x) => !inserted.includes(x));
    let w = order(r.w).filter((x) => !dropped.has(x));
    if (p.length === 0 && w.length === 0) continue;
    if (w.length === 0 && p.length > 0) w = whisper.filter((x) => !dropped.has(x) && x.start > p[0]!.start - 1e-9 && x.start < p.at(-1)!.end);
    if (p.length === 0) {
      if (says(w) !== "") found.push({ kind: "split", w, p });
      continue;
    }
    if (w.length > 0) {
      if (says(w) === says(p)) continue;
      if (count(p) - count(w) >= DROPPED) {
        for (const x of w) dropped.add(x);
        inserted.push(...p);
        found.push({ kind: "split", w: p, p: w, whisperDropped: true } as never);
      } else found.push({ kind: "split", w, p });
    } else if (Math.min(p.at(-1)!.end, p.at(-1)!.start + LONGEST) - p[0]!.start >= GAP_SECONDS - 1e-9) {
      inserted.push(...p);
      found.push({ kind: "gap", w: p, p });
    }
  }

  // Whisper's words with Parakeet's put in, in time order; a word never runs over the next one's start.
  const kept = [...whisper.filter((x) => !dropped.has(x)), ...inserted].sort((p, q) => p.start - q.start);
  const words = kept.map((w, i) => ({ text: w.text, start: w.start, end: r3(Math.max(w.start + 0.01, Math.min(w.end, kept[i + 1]?.start ?? Infinity))) }));
  const at = new Map(kept.map((w, i) => [w, i]));
  const text = (ws: Heard[]) => ws.map((w) => w.text).join(" ");
  // `w` is the kept words and `p` the other reading; where Parakeet's were kept (whisperDropped), Whisper's is the other.
  const disputes = (found as { kind: "split" | "gap"; w: Heard[]; p: Heard[]; whisperDropped?: boolean }[]).map(({ kind, w, p, whisperDropped }) => {
    const ids = w.map((x) => at.get(x)).filter((i): i is number => i !== undefined);
    const all = [...ids.map((i) => words[i]!), ...p];
    const d: TranscriptDispute = {
      kind,
      from: r3(Math.min(...all.map((x) => x.start))),
      to: r3(Math.max(...all.map((x) => x.end))),
      kept: ids.map((i) => `w${i}`),
      readings: whisperDropped ? { whisper: text(p), parakeet: text(w) } : { whisper: kind === "gap" ? "" : text(w), parakeet: text(p) },
    };
    return { d, parakeet: kind === "gap" || !!whisperDropped };
  });
  const sorted = disputes.filter((x) => Number.isFinite(x.d.from)).sort((p, q) => p.d.from - q.d.from);
  return { words, disputes: sorted.map((x) => x.d), parakeet: sorted.flatMap((x, i) => (x.parakeet ? [i] : [])) };
}

/** How long before a stretch's first word a word Whisper heard again may start: its DTW times a first word a little before Parakeet does. */
export const EARLY = 0.3;

/** How alike two readings' words are, 0 to 1: one less their word edit distance over the longer one's length. Two empty readings are alike; an empty one is like no other. */
export function alike(a: string[], b: string[]): number {
  if (a.length === 0 || b.length === 0) return a.length === b.length ? 1 : 0;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) row[j] = Math.min(prev[j]! + 1, row[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = row;
  }
  return 1 - prev[b.length]! / Math.max(a.length, b.length);
}

/**
 * How alike two readings must be, more than this, to agree (530): fewer than one word in five differs. A line of five words or fewer
 * agrees only word for word, so one word heard two ways ("a cocaine solution" or "smoothie") is no majority ("I respect that. Nice." and
 * "I raised my kids. Nice!" are 0.4 alike), while a 17 s stretch heard "gonna" in one window and "going to" in another, or a phrase
 * apart, still agrees (the panel show 1779.6 s: its three windows are 0.87 to 0.96 alike).
 */
export const AGREE = 0.8;

/**
 * Which of several hearings of one stretch most of them agree on (comedy-pass 530): two readings agree when their words (`wordsOf`:
 * lowercase, no punctuation, filler and a doubled word left out, "gonna" as "going to") are more than `AGREE` alike. The winner is the
 * reading more than half of them (itself among them) agree with, the most such, ties to the one most alike all the others; `agree` is how
 * many agree with it. Null when none has a majority. A majority that heard nothing is a reading too: `says(hearings[at])` is "" then. Pure.
 */
export function vote(hearings: Heard[][]): { at: number; agree: number } | null {
  const ws = hearings.map(wordsOf);
  const like = ws.map((a) => ws.map((b) => alike(a, b)));
  let best: { at: number; agree: number; near: number } | null = null;
  for (const [at, row] of like.entries()) {
    const agree = row.filter((x) => x > AGREE).length;
    const near = row.reduce((sum, x) => sum + x, 0);
    if (agree * 2 > ws.length && (!best || agree > best.agree || (agree === best.agree && near > best.near))) best = { at, agree, near };
  }
  return best && { at: best.at, agree: best.agree };
}

/**
 * `lined` with the stretches where Parakeet's words were kept (a gap, or a split Whisper dropped) as Whisper heard them again, each on
 * short windows of its own (comedy-pass 522), several of different padding (530): `again` is each window's words, in the recording's
 * seconds. Each window's words that start inside a stretch (from just after the kept word before it to the next kept word), a word of a
 * neighbour heard again at the window's edge left out, are its reading of the stretch; where more than half the windows agree on words
 * (`vote`), the first agreeing window's words are kept there instead of Parakeet's. It stays a dispute, a split, its readings the hearing
 * again first, then Parakeet's, then Whisper's first where it had one. Where the majority heard nothing there, Parakeet's words stay.
 * Where no reading has a majority, Parakeet's words stay too, and the dispute keeps every window's reading (`whisper again 1`, `2`…).
 * `took`: the stretches whose words are Whisper's now; `undecided`: the ones with no majority. Pure.
 */
export function heardAgain(lined: Lined, again: Heard[][]): Lined & { took: number; undecided: number } {
  const { words, disputes } = lined;
  const gone = new Set<number>();
  const used = new Set<Heard>();
  const swapped = new Map<number, Heard[]>();
  const undecided = new Map<number, Heard[][]>();
  const pk = new Set(lined.parakeet.flatMap((di) => disputes[di]!.kept.map((id) => Number(id.slice(1)))));
  for (const di of lined.parakeet) {
    const d = disputes[di]!;
    const ids = d.kept.map((id) => Number(id.slice(1)));
    if (ids.length === 0) continue;
    const [first, last] = [Math.min(...ids), Math.max(...ids)];
    // Whisper's own neighbours bound the stretch; where the next stretch Parakeet's words were kept in follows straight on (the panel show's 17 s
    // was two gaps), the two meet `EARLY` before its first word, so a word heard again in the pause between them is not lost.
    const prev = pk.has(first - 1) ? undefined : words[first - 1];
    const next = pk.has(last + 1) ? undefined : words[last + 1];
    const lo = pk.has(first - 1) ? words[first]!.start - EARLY : Math.max(d.from - EARLY, prev?.end ?? -Infinity);
    const hi = pk.has(last + 1) ? words[last + 1]!.start - EARLY : Math.min(d.to, next?.start ?? Infinity);
    const twice = (x: Heard) => [prev, next].some((n) => n && keyOf(n) === keyOf(x) && Math.abs(n.start - x.start) <= NEAR);
    const readings = again.map((h) => h.filter((x) => !used.has(x) && x.start >= lo - 1e-9 && x.start < hi && !twice(x)).sort((p, q) => p.start - q.start));
    const won = vote(readings);
    if (!won) {
      undecided.set(di, readings);
      continue;
    }
    const inside = readings[won.at]!;
    if (says(inside) === "") continue;
    for (const x of inside) used.add(x);
    for (const i of ids) gone.add(i);
    swapped.set(di, inside);
  }
  const text = (ws: Heard[]) => ws.map((w) => w.text).join(" ");
  // Every window's reading beside the kept words, where no reading has a majority (530).
  const every = (d: TranscriptDispute, di: number): TranscriptDispute => {
    const rs = undecided.get(di);
    return rs ? { ...d, readings: { ...d.readings, ...Object.fromEntries(rs.map((r, i) => [`whisper again ${i + 1}`, text(r)])) } } : d;
  };
  if (swapped.size === 0) return { ...lined, disputes: disputes.map(every), took: 0, undecided: undecided.size };

  const kept = [...words.filter((_, i) => !gone.has(i)), ...[...swapped.values()].flat()].sort((p, q) => p.start - q.start);
  const out = kept.map((w, i) => ({ text: w.text, start: w.start, end: r3(Math.max(w.start + 0.01, Math.min(w.end, kept[i + 1]?.start ?? Infinity))) }));
  const at = new Map(kept.map((w, i) => [w, i]));
  const ids = (ws: (Heard | undefined)[]) => ws.flatMap((x) => (x && at.has(x) ? [`w${at.get(x)}`] : []));
  const fixed = disputes.map((d, di) => {
    const inside = swapped.get(di);
    if (!inside) return { d: { ...every(d, di), kept: ids(d.kept.map((k) => words[Number(k.slice(1))])) }, parakeet: lined.parakeet.includes(di) };
    const ws = inside.map((x) => out[at.get(x)!]!);
    const first = d.kind === "gap" ? "" : (d.readings.whisper ?? "");
    const readings = { "whisper again": text(inside), parakeet: d.readings.parakeet ?? "", ...(first ? { whisper: first } : {}) };
    return { d: { kind: "split" as const, from: r3(Math.min(d.from, ...ws.map((x) => x.start))), to: r3(Math.max(d.to, ...ws.map((x) => x.end))), kept: ids(inside), readings }, parakeet: false };
  });
  fixed.sort((p, q) => p.d.from - q.d.from);
  return { words: out, disputes: fixed.map((x) => x.d), parakeet: fixed.flatMap((x, i) => (x.parakeet ? [i] : [])), took: swapped.size, undecided: undecided.size };
}
