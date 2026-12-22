// Four hearings of one sound lined up word by word and put to a vote (comedy-pass 516). A is the sound as it is, B the
// same heard from SHIFT on (half a window over, so its window edges fall mid-window of A's, and half an encoder frame
// off A's grid, so it is a hearing of its own), C the sound leveled and D the leveled sound from SHIFT on. Three or four
// agreeing settle a word, kept at the agreeing hearings' mean times; so do two against two others that differ, unless
// the two are the raw pair against a leveled pair that both differ. The rest is a dispute: one reading kept, every
// reading recorded for whoever settles it. Pure: words in, words out, so the engine's words step and the tests both call it.

/** How far apart two hearings' starts may be and still be the same word. Further apart, they never line up. */
export const NEAR = 1;
/**
 * Where B and D start: 30 s, half of hear.mjs's minute window, plus 40 ms, half of Parakeet's 80 ms encoder frame. At
 * exactly 30 s the shifted sound lands on A's frame grid, the encoder sees the same frames, and B repeats A's mistakes
 * (the panel show: 2769 of A's words at the same start to the ms); half a frame off, it hears for itself.
 */
export const SHIFT = 30.04;
/** Which hearing's text a kept word takes, and which reading a dispute keeps among equals: the leveled sound first. */
const PREFER = ["C", "D", "A", "B"];
const PASSES = ["A", "B", "C", "D"];
const SEAM_SLACK = 0.1;

const ms = (s) => Math.round(s * 1000) / 1000;
/** A word as the vote compares it: lowercase, punctuation off ("Coke." and "coke" agree). */
export const norm = (text) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "") || text.toLowerCase();

/**
 * Hearing B's words in seconds of the whole sound: A's words for the first `shift` seconds, then B's (heard from `shift`
 * on) moved by `shift`, less any that start inside A's last word there, so a word cut at the seam is counted once.
 */
export function shifted(aWords, bWords, shift = SHIFT) {
  const head = aWords.filter((w) => w.start < shift);
  const after = Math.max(shift, (head.at(-1)?.end ?? 0) - SEAM_SLACK);
  const tail = bWords.map((w) => ({ ...w, start: ms(w.start + shift), end: ms(w.end + shift) })).filter((w) => w.start >= after);
  return [...head, ...tail];
}

/**
 * Two lists lined up in order (edit distance, scored as the sum over every two hearings): each item stands for `slots`
 * hearings and holds the words of those that heard one (`keys`, normalised). Two words paired cost nothing when they
 * agree and 1 when they don't; a word against a hearing with none there costs 1. So a word joins the column more
 * hearings agree with, and two words more than NEAR apart are never paired. A hair of each pair's time apart breaks
 * ties, so a word pairs with its nearer twin. Out come pairs [x | null, y | null].
 */
function alignPair(xs, ys, xSlots, ySlots) {
  const n = xs.length;
  const m = ys.length;
  const width = m + 1;
  const back = new Uint8Array((n + 1) * width); // 1 pair, 2 x alone, 3 y alone
  const xAlone = (x) => x.keys.length * ySlots;
  const yAlone = (y) => y.keys.length * xSlots;
  let prev = new Float64Array(width);
  let row = new Float64Array(width);
  for (let j = 1; j <= m; j++) {
    prev[j] = prev[j - 1] + yAlone(ys[j - 1]);
    back[j] = 3;
  }
  for (let i = 1; i <= n; i++) {
    const x = xs[i - 1];
    row[0] = prev[0] + xAlone(x);
    back[i * width] = 2;
    for (let j = 1; j <= m; j++) {
      const y = ys[j - 1];
      let best = prev[j] + xAlone(x);
      let how = 2;
      if (row[j - 1] + yAlone(y) < best) {
        best = row[j - 1] + yAlone(y);
        how = 3;
      }
      const apart = Math.abs(x.t - y.t);
      if (apart <= NEAR) {
        let cost = (xSlots - x.keys.length) * y.keys.length + (ySlots - y.keys.length) * x.keys.length;
        for (const a of x.keys) for (const b of y.keys) if (a !== b) cost++;
        const pair = prev[j - 1] + cost + apart * 1e-3;
        if (pair < best) {
          best = pair;
          how = 1;
        }
      }
      row[j] = best;
      back[i * width + j] = how;
    }
    [prev, row] = [row, prev];
  }
  const out = [];
  for (let i = n, j = m; i > 0 || j > 0; ) {
    const how = back[i * width + j];
    if (how === 1) out.push([xs[--i], ys[--j]]);
    else if (how === 2) out.push([xs[--i], null]);
    else out.push([null, ys[--j]]);
  }
  return out.reverse();
}

/**
 * `alignPair` over stretches: the items cut wherever two starts in a row are more than NEAR apart, since no pair can
 * cross such a cut. ponytail: a stretch with no pause over NEAR in any hearing is aligned whole (n·m bytes); a show is
 * cut every few sentences by its laughs, so that stays small.
 */
function align(xs, ys, xSlots, ySlots) {
  const all = [...xs.map((item) => ({ item, side: 0 })), ...ys.map((item) => ({ item, side: 1 }))].sort((a, b) => a.item.t - b.item.t);
  const out = [];
  let from = 0;
  for (let k = 1; k <= all.length; k++) {
    if (k < all.length && all[k].item.t - all[k - 1].item.t <= NEAR) continue;
    const part = all.slice(from, k);
    out.push(...alignPair(part.filter((p) => p.side === 0).map((p) => p.item), part.filter((p) => p.side === 1).map((p) => p.item), xSlots, ySlots));
    from = k;
  }
  return out;
}

const itemOf = (pass, word) => ({ keys: [norm(word.text)], t: word.start, words: { [pass]: word } });
const pairItem = ([x, y]) => {
  const words = { ...x?.words, ...y?.words };
  const present = Object.values(words);
  return { keys: present.map((w) => norm(w.text)), t: present.reduce((s, w) => s + w.start, 0) / present.length, words };
};
const paired = (P, Q, p, q) => align(P.map((w) => itemOf(p, w)), Q.map((w) => itemOf(q, w)), 1, 1).map(pairItem);

/** The four hearings lined up: columns of { A?, B?, C?, D? } words, in time order. The raw pair, the leveled pair, then the two pairs. */
export function columns({ A, B, C, D }) {
  return align(paired(A, B, "A", "B"), paired(C, D, "C", "D"), 2, 2).map(([x, y]) => ({ ...x?.words, ...y?.words }));
}

const best = (group) => PREFER.find((p) => group.includes(p));
const isRawPair = (group) => group.length === 2 && group.includes("A") && group.includes("B");

/**
 * The vote on one reading per hearing ("" where it heard nothing): `settled` the hearings that carry it, or a dispute
 * with the hearing whose reading is kept. Three or four alike settle; two alike settle against two that differ from them
 * and each other, unless the two are A and B (the raw sound twice) against a leveled pair that both differ, or the two
 * heard nothing while the other two heard different words. Two against two keeps the leveled pair's reading when it is
 * raw against leveled; otherwise a dispute keeps its biggest group's reading that has words, ties to C, D, A, B.
 */
export function verdict(keys) {
  const groups = new Map();
  for (const p of PASSES) groups.set(keys[p], [...(groups.get(keys[p]) ?? []), p]);
  const rank = (g) => (keys[g[0]] === "" ? 10 : 0) + PREFER.indexOf(best(g));
  const sorted = [...groups.values()].sort((a, b) => b.length - a.length || rank(a) - rank(b));
  const [top, second] = sorted;
  if (top.length >= 3 || (top.length === 2 && second.length === 1 && !isRawPair(top) && keys[top[0]] !== "")) return { settled: top };
  if (top.length === 2 && second.length === 2 && (isRawPair(top) || isRawPair(second))) return { chosen: "C" };
  return { chosen: best(sorted.find((g) => keys[g[0]] !== "")) };
}

const startOf = (column) => Math.min(...PASSES.filter((p) => column[p]).map((p) => column[p].start));
const endOf = (column) => Math.max(...PASSES.filter((p) => column[p]).map((p) => column[p].end));
const reading = (words) => words.map((w) => w.text).join(" ");
const columnKeys = (column) => Object.fromEntries(PASSES.map((p) => [p, column[p] ? norm(column[p].text) : ""]));

/**
 * The vote. In: the four hearings' words ({ text, start, end } in seconds of the whole sound; B and D already `shifted`).
 * Out: the words kept, in the same shape; the disputes, each { kind: "split", from, to, readings: { A, B, C, D }, chosen,
 * words } with `words` the indices in `words` of the reading kept; and per hearing how many words it had, how many the
 * vote kept, and how many it heard where the vote settled on nothing (dropped).
 */
export function vote(passes) {
  const cols = columns(passes);
  const verdicts = cols.map((c) => verdict(columnKeys(c)));
  const kept = []; // { word, dispute? }
  const disputes = [];
  const stats = Object.fromEntries(PASSES.map((p) => [p, { words: passes[p].length, kept: 0, alone: 0 }]));
  const settledWord = (k) => verdicts[k].settled && cols[k][verdicts[k].settled[0]];
  let k = 0;
  while (k < cols.length) {
    const from = verdicts[k].settled;
    if (settledWord(k)) {
      const mean = (f) => ms(from.reduce((s, p) => s + cols[k][p][f], 0) / from.length);
      kept.push({ word: { text: cols[k][best(from)].text, start: mean("start"), end: mean("end") } });
      for (const p of from) stats[p].kept++;
      k++;
      continue;
    }
    // A run of columns not settled on a word (settled on nothing, or disputed), broken where it pauses more than NEAR.
    let last = k + 1;
    while (last < cols.length && !settledWord(last) && startOf(cols[last]) - endOf(cols[last - 1]) <= NEAR) last++;
    const run = cols.slice(k, last);
    const words = Object.fromEntries(PASSES.map((p) => [p, run.filter((c) => c[p]).map((c) => c[p])]));
    // The run voted again as whole readings, so words heard alike but cut differently ("breath mints", "breathmints") agree.
    const again = verdict(Object.fromEntries(PASSES.map((p) => [p, words[p].map((w) => norm(w.text)).join("")])));
    if (verdicts.slice(k, last).every((v) => v.settled) || (again.settled && words[again.settled[0]].length === 0)) {
      for (const p of PASSES) stats[p].alone += words[p].length;
    } else if (again.settled) {
      for (const w of words[best(again.settled)]) kept.push({ word: { ...w } });
      for (const p of again.settled) stats[p].kept += words[p].length;
    } else {
      const readings = Object.fromEntries(PASSES.map((p) => [p, reading(words[p])]));
      const dispute = { kind: "split", from: ms(Math.min(...run.map(startOf))), to: ms(Math.max(...run.map(endOf))), readings, chosen: again.chosen };
      disputes.push(dispute);
      for (const w of words[again.chosen]) kept.push({ word: { ...w }, dispute });
    }
    k = last;
  }
  return { ...indexed(kept, disputes), stats };
}

/** The kept words in time order, and each dispute given the indices of its words among them. */
function indexed(kept, disputes) {
  const sorted = [...kept].sort((a, b) => a.word.start - b.word.start);
  for (const d of disputes) d.words = [];
  sorted.forEach((k, i) => k.dispute?.words.push(i));
  return { words: sorted.map((k) => k.word), disputes: disputes.sort((a, b) => a.from - b.from) };
}

/** `added` words put in among a vote's `words` as one more dispute, every dispute's indices made right again. */
export function insertDispute({ words, disputes }, added, dispute) {
  const owner = new Map(disputes.flatMap((d) => d.words.map((i) => [i, d])));
  const kept = [...words.map((word, i) => ({ word, dispute: owner.get(i) })), ...added.map((word) => ({ word, dispute }))];
  return indexed(kept, [...disputes, dispute]);
}

/** Stretches of `min` seconds or more in [0, seconds) where no hearing has a word: [from, to] each. */
export function silences(lists, seconds, min = 1) {
  const spans = lists.flat().map((w) => [w.start, w.end]).sort((a, b) => a[0] - b[0]);
  const out = [];
  let reach = 0;
  for (const [start, end] of [...spans, [seconds, seconds]]) {
    if (start - reach >= min) out.push([ms(reach), ms(start)]);
    reach = Math.max(reach, end);
  }
  return out;
}
