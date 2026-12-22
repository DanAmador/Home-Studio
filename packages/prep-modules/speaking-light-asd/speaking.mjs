// What the speaking.light-asd module computes in JavaScript: the samples its face reader looks at (each person's box from the
// people track) and the speaking segments it writes from Light-ASD's scores a frame. Pure functions, run.mjs runs them.

/**
 * The face reader's samples over `from`..`to` (seconds of the recording), `sampleFps` a second: each with the people the people
 * track (a regions body: fps, rows of { frame, regions: { P1: [x, y, w, h] } }) has at its nearest row, if that row is within
 * `there` seconds.
 */
export function samplesOf(film, from, to, sampleFps, there = 0.5) {
  const fps = film.fps > 0 ? film.fps : 30;
  const rows = film.rows.filter((r) => r.frame / fps >= from - there && r.frame / fps <= to + there).sort((a, b) => a.frame - b.frame);
  const out = [];
  let j = 0;
  for (let k = 0; from + k / sampleFps < to; k++) {
    const t = from + k / sampleFps;
    while (j + 1 < rows.length && Math.abs(rows[j + 1].frame / fps - t) <= Math.abs(rows[j].frame / fps - t)) j++;
    const row = rows[j];
    const people = {};
    if (row && Math.abs(row.frame / fps - t) <= there) for (const [p, b] of Object.entries(row.regions ?? {})) if (b && b[2] > 0 && b[3] > 0) people[p] = b;
    out.push({ t: Math.round(t * 1000) / 1000, people });
  }
  return out;
}

const r3 = (x) => Math.round(x * 1000) / 1000;

/**
 * The speaking segments of Light-ASD's scores ({ fps, start, people: { P1: { score: (number | null)[], seen: number[] } } }):
 * each person's score averaged over `smooth` seconds; a person speaks at a frame when it is over `threshold`, or leads everyone
 * else there by `margin` (a phone's sound in a loud room scores everyone lower, and the one talking still leads); stretches of
 * `minSeconds` or more, joined across gaps under `gap`. Each is `{ id, label: person, start, end, attrs: { score, lead?, seen } }`:
 * the mean score, the mean lead over the next best (left out with nobody else there) and the share of frames a face was found in.
 */
export function segmentsOf(scored, { threshold = 0, margin = 0.3, smooth = 0.3, minSeconds = 0.3, gap = 0.2, prefix = "speaking" } = {}) {
  const fps = scored.fps;
  const people = Object.keys(scored.people).sort();
  const k = Math.max(1, Math.round(smooth * fps));
  const smoothed = {};
  for (const p of people) {
    const raw = scored.people[p].score;
    smoothed[p] = raw.map((x, i) => {
      if (x === null) return null;
      let sum = 0;
      let n = 0;
      for (let j = Math.max(0, i - Math.floor(k / 2)); j < Math.min(raw.length, i - Math.floor(k / 2) + k); j++) if (raw[j] !== null) (sum += raw[j]), n++;
      return sum / n;
    });
  }
  const segments = [];
  for (const p of people) {
    const s = smoothed[p];
    const lead = s.map((x, i) => {
      if (x === null) return null;
      const others = people.filter((q) => q !== p && smoothed[q][i] !== null).map((q) => smoothed[q][i]);
      return others.length ? x - Math.max(...others) : null;
    });
    const on = s.map((x, i) => x !== null && (x > threshold || (lead[i] !== null && lead[i] >= margin)));
    const runs = [];
    for (let i = 0; i < on.length; i++) {
      if (!on[i]) continue;
      let j = i;
      while (j < on.length && on[j]) j++;
      const last = runs.at(-1);
      if (last && (i - last[1]) / fps < gap) last[1] = j;
      else runs.push([i, j]);
      i = j;
    }
    for (const [a, b] of runs) {
      if ((b - a) / fps < minSeconds) continue;
      const mean = (xs) => xs.reduce((x, y) => x + y, 0) / xs.length;
      const scores = s.slice(a, b).filter((x) => x !== null);
      const leads = lead.slice(a, b).filter((x) => x !== null);
      const attrs = { score: r3(mean(scores)), seen: r3(mean(scored.people[p].seen.slice(a, b))) };
      if (leads.length) attrs.lead = r3(mean(leads));
      segments.push({ label: p, start: r3(scored.start + a / fps), end: r3(scored.start + b / fps), attrs });
    }
  }
  segments.sort((x, y) => x.start - y.start || x.label.localeCompare(y.label));
  return segments.map((x, n) => ({ id: `${prefix}-${n + 1}`, ...x }));
}
