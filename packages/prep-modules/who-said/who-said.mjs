// What the who-said step computes in JavaScript (two-new-shows 443): each word of a voice gets the person of the picture who
// said it, from three signals and the conversation. Pure functions; run.mjs runs the models and the agent around them.
//   face   Light-ASD's score of each person's face against the voice's own sound, over the word (the picture's seconds are the
//          voice's plus `offset`)
//   voice  how like each person's voice print the word's stretch sounds (speaker embeddings); a print is learned from the
//          stretches where the face model is sure, near the word in time, so whoever stands in a place now is who it learns
//   diar   the diarization label the word falls in, as the person its sure words are seen as
// The votes are joined over the word sequence with a cost for changing speaker (Viterbi, and forward-backward for how sure each
// word is): cheap at a sentence's end or a pause, dear mid-sentence. Words the vote is unsure of go to the agent as lines, with
// the transcript around them and each candidate's evidence.

export const r3 = (x) => Math.round(x * 1000) / 1000;
const r2 = (x) => Math.round(x * 100) / 100;

export const DEFAULTS = {
  /** A pause this long between two words ends a group and makes a change of speaker cheap. */
  pause: 0.3,
  /** A group of words (or a single word) this long or longer gets a voice print of its own. */
  voiceLeast: 0.6,
  /** A group is cut at this many seconds. */
  groupMost: 4,
  /** The face model is sure of a word where its person leads everyone else there by this much (Light-ASD's logit) and is over 0. */
  sureLead: 0.5,
  /** Seconds either way of a word over which each box's voice and each diarization label's person are found; doubled, then tripled, while there are none. */
  window: 240,
  /** Weights of the three signals, in log-odds per unit: the face's logit, the voice's cosine over the mean, the diarization link's share. */
  face: 1,
  voice: 8,
  diar: 2,
  /** What a change of speaker costs, in log-odds: at a sentence's end or a pause, and mid-sentence. */
  cheap: 1,
  dear: 5,
  /** A word whose chosen person is this sure or less (forward-backward's share) is unsure: its line goes to the agent. */
  unsure: 0.75,
  /** ...or a line whose words' own evidence (best person over the next, before smoothing) is this much or less on average. */
  weak: 1,
  /** A word where every face on stage is found and none scores over this (Light-ASD's logit: nobody's mouth moves with it) may be
   *  someone off camera (446): `off` is a choice for it, at this much log-odds. */
  offFace: -0.8,
  off: 1.5,
  /** What a change of speaker costs where the diarization hears one voice on both sides, at a sentence's end or a pause (446). */
  sameVoice: 2.5,
  /** A line this long (seconds) where one person's mic is held at the mouth, or their face's speaking score is `breakFace` or more and
   *  leads the others by `breakLead`, may change speaker inside one diarized voice at the usual cheap cost (503). */
  breakLeast: 0.5,
  breakFace: 1,
  breakLead: 0.5,
  /** What a mic held at a person's mouth adds to their score, in log-odds (503). */
  mic: 3,
};

/** The person who is nobody in the picture: the audience, someone off camera (446). Plan shots holds the shot over their lines. */
export const OFF = "off";

const SENTENCE_END = /[.?!…]["'»«”)\]]*$/;
/** A word that ends a sentence. */
export const endsSentence = (text) => SENTENCE_END.test(String(text ?? "").trim());

const overlap = (a0, a1, b0, b1) => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));

/** The label of the segment a stretch overlaps most, null when it overlaps none. */
export function labelAt(segments, a, b) {
  let best = null;
  let most = 0;
  for (const s of segments) {
    if (s.end <= a || s.start >= b) continue;
    const o = overlap(a, b, s.start, s.end);
    if (o > most) [best, most] = [s.label, o];
  }
  return best;
}

/**
 * The words in groups: a group ends at a pause of `pause` or more, at a sentence's end, where the diarization label changes, or
 * when it reaches `groupMost` seconds. Each `{ from, to, start, end }`, `to` exclusive.
 */
export function groupsOf(words, labels, { pause = DEFAULTS.pause, groupMost = DEFAULTS.groupMost } = {}) {
  const out = [];
  for (let i = 0; i < words.length; i++) {
    const last = out.at(-1);
    const prev = words[i - 1];
    const joins = last && prev && words[i].start - prev.end < pause && !endsSentence(prev.text) && labels[i] === labels[i - 1] && words[i].end - last.start <= groupMost;
    if (joins) {
      last.to = i + 1;
      last.end = words[i].end;
    } else out.push({ from: i, to: i + 1, start: words[i].start, end: words[i].end });
  }
  return out;
}

/**
 * Each person's face score over a stretch of the voice (`a`..`b`, the picture `offset` later): the mean of Light-ASD's scores
 * ({ fps, start, people: { P1: { score: (number | null)[] } } }) over its frames, a short word read over 0.2 s around its middle.
 * A person with no score there (not on stage) is left out.
 */
export function faceOf(scored, offset, a, b) {
  const mid = (a + b) / 2;
  const [x, y] = b - a < 0.2 ? [mid - 0.1, mid + 0.1] : [a, b];
  const i0 = Math.max(0, Math.floor((x + offset - scored.start) * scored.fps));
  const i1 = Math.ceil((y + offset - scored.start) * scored.fps);
  const out = {};
  for (const [p, v] of Object.entries(scored.people)) {
    let sum = 0;
    let n = 0;
    for (let i = i0; i < Math.min(i1, v.score.length); i++) if (v.score[i] !== null && v.score[i] !== undefined) (sum += v.score[i]), n++;
    if (n > 0 && n >= (i1 - i0) / 2) out[p] = sum / n;
  }
  return out;
}

/** Who the face model is sure said a word: the person leading everyone else there by `sureLead`, their score over 0; else null. */
export function sureOf(face, sureLead = DEFAULTS.sureLead) {
  const ranked = Object.entries(face).sort((p, q) => q[1] - p[1]);
  if (!ranked.length || ranked[0][1] <= 0) return null;
  const lead = ranked.length > 1 ? ranked[0][1] - ranked[1][1] : ranked[0][1];
  return lead >= sureLead ? ranked[0][0] : null;
}

const unit = (v) => {
  const n = Math.hypot(...v);
  return n > 0 ? v.map((x) => x / n) : v;
};
const dot = (a, b) => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
};

/**
 * What one person is learned as near a time: of `items` ({ t, who, value }) sorted by t, those of each person within `window`
 * seconds of `t` (doubled, then tripled, while fewer than `least`). Answers { P1: [items] }.
 */
function near(items, t, people, window, least) {
  const out = {};
  for (const p of people) {
    for (const w of [window, 2 * window, 3 * window]) {
      const mine = items.filter((x) => x.who === p && Math.abs(x.t - t) <= w);
      if (mine.length >= least) {
        out[p] = mine;
        break;
      }
    }
  }
  return out;
}

const meanOf = (vectors, weights) => {
  const sum = new Array(vectors[0].length).fill(0);
  vectors.forEach((v, k) => {
    for (let i = 0; i < sum.length; i++) sum[i] += v[i] * (weights?.[k] ?? 1);
  });
  return unit(sum);
};

// ---- the voices -----------------------------------------------------------------------------------------------------

/**
 * Stretches of sure speech for learning the voices: the picture's speaking segments ({ start, end, label, attrs: { lead, seen } },
 * the picture's seconds) whose person leads by `sureLead` with their face found in half the frames, at least `least` seconds,
 * outside `holdOut` ([from, to] of the voice's seconds), cut into pieces of at most `most` seconds, each where words were said
 * over half of it. Answers { start, end, box } in the voice's seconds.
 */
export function sureStretches(speaking, words, offset, { sureLead = DEFAULTS.sureLead, least = 1, most = 4, holdOut = null } = {}) {
  const said = [...words].sort((a, b) => a.start - b.start);
  const talk = (a, b) => said.reduce((n, w) => (w.start >= b ? n : n + overlap(a, b, w.start, w.end)), 0);
  const out = [];
  for (const s of speaking) {
    if ((s.attrs?.lead ?? 0) < sureLead || (s.attrs?.seen ?? 1) < 0.5) continue;
    let [a, b] = [s.start - offset, s.end - offset];
    if (holdOut && b > holdOut[0] && a < holdOut[1]) {
      // The part outside the held out span, the longer side.
      [a, b] = holdOut[0] - a >= b - holdOut[1] ? [a, Math.min(b, holdOut[0])] : [Math.max(a, holdOut[1]), b];
    }
    if (b - a < least) continue;
    const n = Math.ceil((b - a) / most);
    for (let k = 0; k < n; k++) {
      const [x, y] = [a + ((b - a) * k) / n, a + ((b - a) * (k + 1)) / n];
      if (y - x >= least && talk(x, y) >= (y - x) / 2) out.push({ start: r3(x), end: r3(y), box: s.label });
    }
  }
  return out;
}

/**
 * The voices: `items` ({ value: a unit embedding, seconds, box }) joined by average linkage while the closest two clusters'
 * mean cosine is `join` or more; a cluster under `least` seconds is no voice. Each voice { id: V1…, centroid, seconds, items,
 * boxes: { P1: seconds }, within: its items' mean cosine to its centroid, against: to the closest other voice's }, by seconds; with `between`, the cosine of each
 * two centroids, and `assign` (each item's voice id, null for one in no voice).
 */
export function voicesOf(items, { join = 0.5, least = 20 } = {}) {
  const n = items.length;
  let clusters = items.map((x, i) => ({ members: [i] }));
  // Average linkage over a matrix of the mean cosine between clusters, updated as they join (Lance-Williams).
  const sim = items.map((x) => items.map((y) => dot(x.value, y.value)));
  const alive = new Array(n).fill(true);
  for (;;) {
    let [bi, bj, best] = [-1, -1, -Infinity];
    for (let i = 0; i < n; i++) {
      if (!alive[i]) continue;
      const row = sim[i];
      for (let j = i + 1; j < n; j++) if (alive[j] && row[j] > best) [bi, bj, best] = [i, j, row[j]];
    }
    if (bi < 0 || best < join) break;
    const [ni, nj] = [clusters[bi].members.length, clusters[bj].members.length];
    for (let k = 0; k < n; k++) {
      if (!alive[k] || k === bi || k === bj) continue;
      const v = (sim[bi][k] * ni + sim[bj][k] * nj) / (ni + nj);
      sim[bi][k] = v;
      sim[k][bi] = v;
    }
    clusters[bi] = { members: [...clusters[bi].members, ...clusters[bj].members] };
    alive[bj] = false;
  }
  clusters = clusters.filter((_, i) => alive[i]);
  const kept = clusters
    .map((c) => {
      const mine = c.members.map((i) => items[i]);
      const seconds = mine.reduce((s, x) => s + x.seconds, 0);
      const centroid = meanOf(mine.map((x) => x.value), mine.map((x) => x.seconds));
      const boxes = {};
      for (const x of mine) boxes[x.box] = r2((boxes[x.box] ?? 0) + x.seconds);
      const within = r2(mine.reduce((s, x) => s + dot(x.value, centroid), 0) / mine.length);
      return { members: c.members, centroid, seconds: r2(seconds), boxes, within };
    })
    .filter((v) => v.seconds >= least);
  // How far each voice's own stretches are from the closest other voice: `within` against `against` is how well they separate.
  for (const v of kept) {
    const others = kept.filter((u) => u !== v);
    v.against = others.length ? r2(v.members.reduce((s, i) => s + Math.max(...others.map((u) => dot(items[i].value, u.centroid))), 0) / v.members.length) : null;
  }
  const voices = kept
    .sort((a, b) => b.seconds - a.seconds)
    .map((v, k) => ({ id: `V${k + 1}`, ...v }));
  const assign = new Array(n).fill(null);
  for (const v of voices) for (const i of v.members) assign[i] = v.id;
  const between = {};
  for (const a of voices) for (const b of voices) if (a.id < b.id) between[`${a.id}-${b.id}`] = r2(dot(a.centroid, b.centroid));
  return { voices: voices.map(({ members, ...v }) => ({ ...v, items: members.length })), between, assign };
}

/** The voice an embedding is closest to, and how close (cosine). */
export function nearestVoice(e, voices) {
  let best = null;
  for (const v of voices) {
    const s = dot(e, v.centroid);
    if (!best || s > best.sim) best = { id: v.id, sim: s };
  }
  return best;
}

/**
 * Each person's voice print near `t`: of `lined` ({ t, who: the box, voice, seconds }: a sure stretch, the box its face was in and the
 * voice it sounds like), the voice with the most seconds in each box within `window` (widened while there are none). The voice
 * is the identity; the box is where it stands in this stretch of the show.
 */
export function printsNear(lined, voices, t, people, { window = DEFAULTS.window } = {}) {
  const byId = new Map(voices.map((v) => [v.id, v]));
  const out = {};
  for (const [p, items] of Object.entries(near(lined, t, people, window, 1))) {
    const secs = {};
    for (const x of items) if (x.voice) secs[x.voice] = (secs[x.voice] ?? 0) + x.seconds;
    const top = Object.entries(secs).sort((a, b) => b[1] - a[1])[0];
    if (top) out[p] = byId.get(top[0]);
  }
  return out;
}

/**
 * Who said each word, by vote. `words` ({ id, text, start, end }, sorted, seconds of the voice), `labels` (each word's
 * diarization label or null), `faces` (each word's faceOf), `embeddings` (each word's voice embedding, its own when it is long
 * enough, else its group's, else null), the `voices` learned (voicesOf) and `lined` (printsNear's), and `mics` (optional: whom each word's
 * picture shows with a mic held at their mouth, "" or null for none, 503). Answers per word { who, confidence, face, voice, diar, scores } where face, voice and diar
 * are whom each signal alone puts first ("" when it has no say), or null `who` where nobody is on stage.
 */
export function vote(words, { labels, faces, embeddings, voices = [], lined = [], present = [], mics = [] }, opts = {}) {
  const o = { ...DEFAULTS, ...opts };
  // What the face model is sure of, word by word, and the embeddings of sure words (a word's own or its group's, once a group).
  const sure = faces.map((f) => sureOf(f, o.sureLead));
  const sureLabels = words.flatMap((w, i) => (sure[i] && labels[i] ? [{ t: (w.start + w.end) / 2, who: sure[i], value: labels[i], d: w.end - w.start }] : []));

  // Stretches where one person is held to be talking: the diarization's one voice says nothing there, and may be changed in (503).
  const runs = breaksOf(words, faces, mics, o);
  const inRun = new Set(runs.flatMap(([a, b]) => Array.from({ length: b - a }, (_, k) => a + k)));
  const free = new Set(runs.flat());
  const emissions = words.map((w, i) => {
    const t = (w.start + w.end) / 2;
    // Who is on stage: whoever has a face score, and whoever the picture's people track has there with their face lost (446).
    const here = [...new Set([...Object.keys(faces[i]), ...(present[i] ?? [])])].sort();
    const score = {};
    const winner = (s, least) => {
      const ranked = Object.entries(s).sort((p, q) => q[1] - p[1]);
      return ranked.length > 1 && ranked[0][1] - ranked[1][1] >= least ? ranked[0][0] : "";
    };
    const face = {};
    for (const p of here) if (p in faces[i]) face[p] = o.face * Math.max(-3, Math.min(3, faces[i][p]));
    const voice = {};
    const e = embeddings[i];
    if (e && here.length > 1) {
      const prints = printsNear(lined, voices, t, here, o);
      const sims = Object.fromEntries(Object.entries(prints).map(([p, v]) => [p, dot(e, v.centroid)]));
      const known = Object.keys(sims);
      if (known.length > 1) {
        const mean = known.reduce((n, p) => n + sims[p], 0) / known.length;
        for (const p of known) voice[p] = o.voice * (sims[p] - mean);
      }
    }
    const diar = {};
    if (labels[i] && here.length > 1 && !inRun.has(i)) {
      const seen = near(sureLabels.filter((x) => x.value === labels[i]), t, here, o.window, 1);
      const secs = Object.fromEntries(here.map((p) => [p, (seen[p] ?? []).reduce((n, x) => n + x.d, 0)]));
      const all = Object.values(secs).reduce((a, b) => a + b, 0);
      if (all > 0) for (const p of here) diar[p] = o.diar * (secs[p] / all - 1 / here.length);
    }
    for (const p of here) score[p] = (face[p] ?? 0) + (voice[p] ?? 0) + (diar[p] ?? 0) + (mics[i] === p ? o.mic : 0);
    // Every face found and none moving with the sound: maybe nobody on stage said it.
    const seen = here.filter((p) => p in faces[i]);
    if (seen.length && seen.length === here.length && Math.max(...seen.map((p) => faces[i][p])) <= o.offFace) score[OFF] = o.off;
    const ranked = Object.values(score).sort((a, b) => b - a);
    const margin = ranked.length > 1 ? ranked[0] - ranked[1] : Infinity;
    return { score, margin, face: winner(face, 0.1), voice: winner(voice, 0.4), diar: winner(diar, 0.2), detail: { face, voice, diar } };
  });
  const decided = smooth(words, emissions.map((x) => x.score), { ...o, labels, free });
  return words.map((_, i) => ({ ...decided[i], margin: r2(Math.min(99, emissions[i].margin)), face: emissions[i].face, voice: emissions[i].voice, diar: emissions[i].diar, detail: emissions[i].detail }));
}

/** Whether a change of speaker before word `i` is cheap: after a sentence's end or a pause. */
export const boundary = (words, i, pause = DEFAULTS.pause) => i > 0 && (endsSentence(words[i - 1].text) || words[i].start - words[i - 1].end >= pause);

/**
 * Where one diarized voice may change speaker (503): the stretches, each [from, to) of word indexes, of at
 * least `breakLeast` seconds where one person is held to be talking, by a mic at their mouth (`mics`) or a face score of `breakFace`
 * or more leading everyone else by `breakLead`. Answers the stretches as [from, to) word indexes.
 */
export function breaksOf(words, faces, mics = [], { breakLeast = DEFAULTS.breakLeast, breakFace = DEFAULTS.breakFace, breakLead = DEFAULTS.breakLead } = {}) {
  const held = words.map((_, i) => {
    if (mics[i]) return mics[i];
    const ranked = Object.entries(faces[i] ?? {}).sort((a, b) => b[1] - a[1]);
    return ranked.length && ranked[0][1] >= breakFace && (ranked.length === 1 || ranked[0][1] - ranked[1][1] >= breakLead) ? ranked[0][0] : "";
  });
  const out = [];
  for (let i = 0; i < words.length; ) {
    let j = i + 1;
    while (held[i] && j < words.length && held[j] === held[i]) j++;
    if (held[i] && words[j - 1].end - words[i].start >= breakLeast) out.push([i, j]);
    i = j;
  }
  return out;
}

const lse = (xs) => {
  const m = Math.max(...xs);
  return m === -Infinity ? -Infinity : m + Math.log(xs.reduce((n, x) => n + Math.exp(x - m), 0));
};

/**
 * The best sequence of speakers over the words (Viterbi), each word's `score` ({ P1: log-odds }) its emission, a change of
 * speaker costing `cheap` at a boundary (`sameVoice` where `labels`, the diarization's, are one voice on both sides, unless `broken` there) and `dear` elsewhere; and how sure each word is (forward-backward's share of its chosen
 * person). A word with nobody to choose from is null and starts afresh.
 */
export function smooth(words, scores, { cheap = DEFAULTS.cheap, dear = DEFAULTS.dear, pause = DEFAULTS.pause, sameVoice = DEFAULTS.sameVoice, labels = [], free = new Set() } = {}) {
  const out = new Array(words.length);
  // Runs of words that have someone to choose from.
  let i = 0;
  while (i < words.length) {
    if (!Object.keys(scores[i]).length) {
      out[i] = { who: null, confidence: 0 };
      i++;
      continue;
    }
    let j = i;
    while (j < words.length && Object.keys(scores[j]).length) j++;
    const people = [...new Set(scores.slice(i, j).flatMap((s) => Object.keys(s)))].sort();
    const em = (k, p) => (p in scores[k] ? scores[k][p] : -Infinity);
    // One voice heard on both sides (the diarization's label, 446): a change there costs more, even at a boundary.
    const same = (k) => !!labels[k] && labels[k] === labels[k - 1] && !free.has(k);
    const move = (k, a, b) => (a === b ? 0 : -(boundary(words, k, pause) ? (same(k) ? Math.max(cheap, sameVoice) : cheap) : dear));
    // Viterbi.
    let best = people.map((p) => em(i, p));
    const back = [];
    for (let k = i + 1; k < j; k++) {
      const from = people.map((b) => {
        let arg = 0;
        for (let a = 1; a < people.length; a++) if (best[a] + move(k, people[a], b) > best[arg] + move(k, people[arg], b)) arg = a;
        return arg;
      });
      best = people.map((b, bi) => best[from[bi]] + move(k, people[from[bi]], b) + em(k, b));
      back.push(from);
    }
    const path = new Array(j - i);
    path[j - i - 1] = best.indexOf(Math.max(...best));
    for (let k = j - i - 1; k > 0; k--) path[k - 1] = back[k - 1][path[k]];
    // Forward-backward, for each word's share.
    const fwd = [people.map((p) => em(i, p))];
    for (let k = i + 1; k < j; k++) fwd.push(people.map((b) => lse(people.map((a, ai) => fwd.at(-1)[ai] + move(k, a, b))) + em(k, b)));
    const bwd = new Array(j - i);
    bwd[j - i - 1] = people.map(() => 0);
    for (let k = j - 1; k > i; k--) bwd[k - 1 - i] = people.map((a) => lse(people.map((b, bi) => move(k, a, b) + em(k, b) + bwd[k - i][bi])));
    for (let k = i; k < j; k++) {
      const post = people.map((_, pi) => fwd[k - i][pi] + bwd[k - i][pi]);
      const z = lse(post);
      out[k] = { who: people[path[k - i]], confidence: r2(Math.exp(post[path[k - i]] - z)) };
    }
    i = j;
  }
  return out;
}

// ---- the conversation ---------------------------------------------------------------------------------------------

/**
 * The words as lines: a line is one person's words up to a boundary. Each { from, to, who, start, end, text, unsure }: unsure
 * where a word is `unsure` sure or less, or the words' own evidence is `weak` on average.
 */
export function linesOf(words, decided, { unsure = DEFAULTS.unsure, weak = DEFAULTS.weak, pause = DEFAULTS.pause } = {}) {
  const out = [];
  words.forEach((w, i) => {
    const last = out.at(-1);
    if (last && decided[i].who === last.who && !boundary(words, i, pause)) {
      last.to = i + 1;
      last.end = w.end;
      last.text += ` ${w.text}`;
    } else out.push({ from: i, to: i + 1, who: decided[i].who, start: w.start, end: w.end, text: w.text });
  });
  for (const l of out) {
    const mine = decided.slice(l.from, l.to);
    l.unsure = l.who !== null && (mine.some((d) => d.confidence <= unsure) || mine.reduce((n, d) => n + (d.margin ?? 99), 0) / mine.length <= weak);
  }
  return out;
}

const signed = (x) => `${x >= 0 ? "+" : "−"}${Math.abs(x).toFixed(1)}`;

/** One line's evidence for each candidate, as the agent reads it. */
function evidenceOf(line, decided) {
  const parts = [];
  const sum = (k) => {
    const s = {};
    for (let i = line.from; i < line.to; i++) for (const [p, v] of Object.entries(decided[i].detail?.[k] ?? {})) s[p] = (s[p] ?? 0) + v / (line.to - line.from);
    return s;
  };
  for (const [k, name] of [["face", "mouth moving with the sound"], ["voice", "sounds like their voice"], ["diar", "voice clustering"]]) {
    const s = sum(k);
    if (Object.keys(s).length) parts.push(`${name}: ${Object.entries(s).sort().map(([p, v]) => `${p} ${signed(v)}`).join(", ")}`);
  }
  return parts.join("; ");
}

/**
 * The agent's prompt for one stretch: the transcript's lines (numbered, each with when, who the vote chose and how sure), the
 * unsure ones marked with their evidence; it answers who said each marked line.
 */
export function promptFor(lines, decided, { people, where = {}, language = "" }) {
  const cast = people.filter((p) => p !== OFF).map((p) => `${p}${where[p] ? ` (${where[p]})` : ""}`).join(", ");
  const rows = lines.map((l, n) => {
    const head = `[${n + 1}] ${l.start.toFixed(1)}s ${l.who ?? "?"}${l.unsure ? " ??" : ""}: ${l.text}`;
    return l.unsure ? `${head}\n     evidence (log-odds, + for): ${evidenceOf(l, decided)}` : head;
  });
  return [
    `Below is a stretch of a transcript${language ? ` (${language})` : ""} of people talking on a stage, filmed by one camera. The people in the picture are ${cast}. Each line says when it starts (seconds), who a vote of three signals thinks said it, and the words.`,
    "The signals: a model that watches each face's mouth with the sound (it misses faces turned away or in the dark), how much the line sounds like each person's voice, and a clustering of the voices on the one shared microphone (which tends to fold short remarks into whoever talks most).",
    'Lines marked "??" are the ones the vote is unsure of, each with its evidence. Decide who said each marked line from the conversation itself: a question and who answers it, someone being addressed or named, a reaction or interjection to what the other just said, someone finishing their own sentence, who is telling a story or reading out. Use the evidence where the conversation leaves it open. A line may be split where it plainly changes speaker: give its words in order with who said each part.',
    `Someone not in the picture may talk too: the audience answering a question, someone off camera. Such a line is "${OFF}"; a line nobody on stage moves their mouth for, that answers a question put to the audience, is likely theirs.`,
    'Answer only JSON: {"lines": [{"line": <number>, "who": "<person>", "why": "<a few words>"}]}, or for a split line {"line": <number>, "parts": [{"words": "<the words as written>", "who": "<person>"}], "why": "<a few words>"}. One entry per marked line, the person one of: ' + [...people.filter((p) => p !== OFF), OFF].join(", ") + ".",
    "",
    ...rows,
  ].join("\n");
}

/**
 * The agent's answer laid over the words: each answered unsure line's words get its person (split lines by their parts, in
 * order); `by` "conversation". Answers the words changed. An answer naming a line that isn't marked, or someone not there, is
 * passed over and said in `notes`.
 */
export function applyAnswer(answer, lines, decided, { people }) {
  const notes = [];
  const changed = [];
  const set = (i, who, why) => {
    if (decided[i].who !== who) changed.push(i);
    decided[i] = { ...decided[i], who, by: "conversation", why, confidence: Math.max(decided[i].confidence, 0.8) };
  };
  for (const a of Array.isArray(answer?.lines) ? answer.lines : []) {
    const line = lines[Number(a?.line) - 1];
    if (!line || !line.unsure) {
      notes.push(`The agent answered line ${a?.line}, which isn't marked.`);
      continue;
    }
    const why = typeof a.why === "string" ? a.why.slice(0, 200) : "";
    if (Array.isArray(a.parts) && a.parts.length) {
      let i = line.from;
      for (const part of a.parts) {
        if (!people.includes(part?.who)) {
          notes.push(`The agent named ${part?.who} for line ${a.line}, who isn't there.`);
          break;
        }
        const n = String(part.words ?? "").trim().split(/\s+/).filter(Boolean).length;
        for (const end = Math.min(line.to, i + Math.max(1, n)); i < end; i++) set(i, part.who, why);
      }
      continue;
    }
    if (!people.includes(a.who)) {
      notes.push(`The agent named ${a.who} for line ${a.line}, who isn't there.`);
      continue;
    }
    for (let i = line.from; i < line.to; i++) set(i, a.who, why);
  }
  return { changed, notes };
}

/** Stretches of lines for the agent: each unsure line with `context` lines either side, stretches that touch joined. */
export function stretchesOf(lines, context = 8) {
  const out = [];
  lines.forEach((l, n) => {
    if (!l.unsure) return;
    const [a, b] = [Math.max(0, n - context), Math.min(lines.length, n + context + 1)];
    const last = out.at(-1);
    if (last && a <= last[1]) last[1] = b;
    else out.push([a, b]);
  });
  return out;
}

/** The who-said segments: one a word, labelled with its person; `tags` the signals that put someone else first. */
export function segmentsOf(words, decided, prefix = "who-said") {
  return words.flatMap((w, i) => {
    const d = decided[i];
    if (!d.who) return [];
    const against = ["face", "voice", "diar"].filter((k) => d[k] && d[k] !== d.who);
    return [
      {
        id: `${prefix}-${w.id}`,
        label: d.who,
        start: r3(w.start),
        end: r3(w.end),
        title: w.text,
        ...(against.length ? { tags: against } : {}),
        attrs: { word: w.id, confidence: d.confidence, face: d.face ?? "", voice: d.voice ?? "", diar: d.diar ?? "", by: d.by ?? "vote" },
      },
    ];
  });
}
