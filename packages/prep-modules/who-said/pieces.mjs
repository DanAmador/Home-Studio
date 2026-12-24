// The fixed pieces of a recording's own time the who-said step keeps its study in (one-look-fast 782), so every cut reads the
// pieces it touches and a second studied for one cut is never studied again for the next. Pure functions; run.mjs runs the models.
//   faces    10 s pieces, each face sample read once and on its own, so a piece needs nothing from its neighbours
//   scores   60 s pieces of Light-ASD's scores, each scored with MARGIN more seconds on either side, which are then dropped

/** Seconds of a piece of faces, and of a piece of scores. */
export const FACE_PIECE = 10;
export const SCORE_PIECE = 60;
/**
 * Seconds scored either side of a piece of scores and not kept. Light-ASD averages windows of 1 to 6 s laid end to end from where
 * the scoring starts (asd.py's DURATIONS): over 6 s, every window a kept frame is in is a whole one, and at 7.6 s (190 frames)
 * no length's windows end on the piece's own edge, where a cut plays straight through.
 */
export const MARGIN = 7.6;

const EPS = 1e-6;

/** The numbers of the pieces of `size` seconds that `from`..`to` touches: piece n is n * size to (n + 1) * size. */
export function piecesIn(from, to, size) {
  const out = [];
  for (let n = Math.max(0, Math.floor((from + EPS) / size)); n * size < to - EPS; n++) out.push(n);
  return out;
}

/** What is scored for piece `n` of scores: it and its margins, inside the recording (`end` seconds long, unknown when not a number). */
export function scoreSpan(n, end = Infinity) {
  const from = Math.max(0, n * SCORE_PIECE - MARGIN);
  return { from, to: Math.min((n + 1) * SCORE_PIECE + MARGIN, Number.isFinite(end) && end > from ? end : Infinity) };
}

/** `ns` (ascending) in runs of neighbours, at most `most` long: what the face reader reads in one go. */
export function runsOf(ns, most) {
  const out = [];
  for (const n of ns) {
    const last = out.at(-1);
    if (last && last.at(-1) === n - 1 && last.length < most) last.push(n);
    else out.push([n]);
  }
  return out;
}

/**
 * Light-ASD's scores over `from`..`to` out of the pieces it touches (`[{ n, scored }]`, `scored` as asd.py wrote it, margins and
 * all), in asd.py's own shape: each frame from the piece it is in, null where nothing was scored. A person nobody has a score
 * for there is left out, as asd.py leaves out who isn't there.
 */
export function stitch(pieces, from, to) {
  const fps = 25;
  const first = Math.max(0, Math.floor(from * fps + EPS));
  const frames = Math.max(0, Math.ceil(to * fps - EPS) - first);
  const people = {};
  for (const { n, scored } of pieces) {
    const at = Math.round(scored.start * fps);
    const a = Math.max(first, n * SCORE_PIECE * fps);
    const b = Math.min(first + frames, (n + 1) * SCORE_PIECE * fps, at + scored.frames);
    for (const [p, v] of Object.entries(scored.people)) {
      people[p] ??= { score: new Array(frames).fill(null), mouth: new Array(frames).fill(0), seen: new Array(frames).fill(0) };
      for (let f = a; f < b; f++) for (const k of ["score", "mouth", "seen"]) people[p][k][f - first] = v[k][f - at] ?? (k === "score" ? null : 0);
    }
  }
  return { fps, start: first / fps, frames, people: Object.fromEntries(Object.entries(people).filter(([, v]) => v.score.some((x) => x !== null)).sort(([a], [b]) => (a < b ? -1 : 1))) };
}
