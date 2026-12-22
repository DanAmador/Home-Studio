// The clean-sound module's logic, plain code with no dependencies (ticket 510, the owner's v6): the laugh curve, the room's
// level riding it, the pieces DPDFNet hears, and the ffmpeg graph that mixes the voice and the room again.

export const RATE = 48000;
/** The audio-events channels a laugh is: the room rides the loudest of them. */
export const LAUGH_LABELS = ["laughter", "giggling", "snicker", "belly_laugh", "chuckle_chortle"];

/** The laugh curve of an audio-events body (channel-major bytes, value/255) and its index head: the loudest laugh channel per frame. */
export function laughCurve(bytes, head) {
  const F = head.frames;
  const channels = LAUGH_LABELS.map((l) => head.labels.indexOf(l)).filter((c) => c >= 0);
  const values = new Float32Array(F);
  for (let f = 0; f < F; f++) {
    let m = 0;
    for (const c of channels) m = Math.max(m, bytes[c * F + f]);
    values[f] = m / 255;
  }
  return { hop: head.hop, start: head.start ?? 0, values };
}

/** The curve at second `x`, straight between frames, 0 outside it. */
export function strengthAt(curve, x) {
  const f = (x - curve.start) / curve.hop;
  const i = Math.floor(f);
  const w = f - i;
  const v = (k) => (k >= 0 && k < curve.values.length ? curve.values[k] : 0);
  return v(i) * (1 - w) + v(i + 1) * w;
}

/**
 * The room's gain over `seconds`, one linear value each `step` (v6): `room` dB with no laugh, rising with the laugh's strength
 * (0.2 to 0.8 of the curve) to `laughs` dB at a full laugh, 0.15 s ahead so the fader starts as the laugh does, through two
 * smoothing stages in a row (each up 0.3 s, down 0.9 s) so it eases in and out.
 */
export function roomGains(curve, seconds, { room = -12, laughs = 10, step = 0.01, up = 0.3, down = 0.9, ahead = 0.15 } = {}) {
  const n = Math.round(seconds / step) + 1;
  const out = new Float32Array(n);
  let g = room;
  let h = room;
  for (let i = 0; i < n; i++) {
    const s = Math.min(1, Math.max(0, (strengthAt(curve, i * step + ahead) - 0.2) / 0.6));
    const target = room + (laughs - room) * s;
    const tau = target > h ? up : down;
    h += (target - h) * (1 - Math.exp(-step / tau));
    g += (h - g) * (1 - Math.exp(-step / tau));
    out[i] = 10 ** (g / 20);
  }
  return out;
}

/** The gains as a 48 kHz envelope, each held `step` seconds, in blocks for `write`: what the mix multiplies the room by. */
export function writeEnvelope(gains, step, write, block = 1000) {
  const hold = Math.round(step * RATE);
  for (let i = 0; i < gains.length; i += block) {
    const part = gains.subarray(i, i + block);
    const samples = new Float32Array(part.length * hold);
    for (let k = 0; k < part.length; k++) samples.fill(part[k], k * hold, (k + 1) * hold);
    write(samples);
  }
}

/**
 * The pieces DPDFNet hears of `total` samples: each `piece` long plus `overlap` either side to settle in, of which only its own
 * stretch (`keep`, in the piece's samples) is kept, so the pieces join end to end.
 */
export function piecesOf(total, piece, overlap) {
  const out = [];
  for (let from = 0; from < total; from += piece) {
    // A last piece shorter than the overlap goes with the one before it, so every join has room to fade.
    const to = total - (from + piece) < overlap ? total : from + piece;
    const start = Math.max(0, from - overlap);
    const end = Math.min(total, to + overlap);
    out.push({ start, end, keep: { from: from - start, to: to - start } });
    if (to === total) break;
  }
  return out;
}

/**
 * The voice of every piece, joined into `write`: each piece's own stretch, and across each join `fade` samples where the piece
 * before fades out as the next fades in (two hearings of one moment differ a little, so a hard join can click). `hear(p)` answers
 * the model's samples for the piece's `start`..`end`.
 */
export function joinPieces(pieces, fade, hear, write) {
  const half = Math.floor(fade / 2);
  let tail = null;
  for (const [k, p] of pieces.entries()) {
    const heard = hear(p, k);
    const at = (i) => (i >= 0 && i < heard.length ? heard[i] : 0);
    const first = k > 0 ? p.keep.from + half : p.keep.from;
    const last = k < pieces.length - 1 ? p.keep.to - half : p.keep.to;
    if (tail) {
      const blend = new Float32Array(tail.length);
      for (let i = 0; i < tail.length; i++) {
        const w = (i + 0.5) / tail.length;
        blend[i] = tail[i] * (1 - w) + at(p.keep.from - half + i) * w;
      }
      write(blend);
    }
    const own = new Float32Array(Math.max(0, last - first));
    for (let i = 0; i < own.length; i++) own[i] = at(first + i);
    write(own);
    tail = k < pieces.length - 1 ? Float32Array.from({ length: 2 * half }, (_, i) => at(last + i)) : null;
  }
}

/**
 * The mix (the trial's mix5.sh): input 0 the recording's sound, input 1 the voice (mono 48 kHz float), and input 2, when the room
 * rides the laughs, its gain envelope (mono 48 kHz float). The room is each side of the recording less the voice, highpassed at
 * 150 Hz, no echo or width of its own, at `room` dB or multiplied by the envelope; the voice is EQ'd, de-essed and compressed,
 * and ducks the room gently as it speaks (threshold 0.1, ratio 2).
 * The trial rode the room with asendcmd; on a whole show it checks every command each 10 ms (quadratic), so the envelope is a stream.
 */
export function mixGraph({ room = -12, ride = false } = {}) {
  const level = (10 ** (room / 20)).toFixed(4);
  const gain = ride ? "[roomf];[2:a]pan=stereo|c0=c0|c1=c0[env];[roomf][env]amultiply" : `,volume=${level}`;
  return [
    "[1:a]asplit=3[v1][v2][v3]",
    `[0:a:0]aresample=${RATE},aformat=channel_layouts=stereo,channelsplit=channel_layout=stereo[L][R]`,
    "[L][v1]amerge=inputs=2,pan=mono|c0=c0-c1[rl]",
    "[R][v2]amerge=inputs=2,pan=mono|c0=c0-c1[rr]",
    `[rl][rr]join=inputs=2:channel_layout=stereo,highpass=f=150,lowpass=f=12000,afftdn=nr=8:nf=-45${gain}[roomg]`,
    "[v3]highpass=f=90,equalizer=f=250:t=q:w=1:g=-3,equalizer=f=3000:t=q:w=1.2:g=3,highshelf=f=8000:g=1.5,deesser=i=0.4,acompressor=threshold=-22dB:ratio=3:attack=8:release=120:knee=4:makeup=3,asplit=2[voice][key0]",
    "[key0]pan=stereo|c0=c0|c1=c0[key]",
    "[roomg][key]sidechaincompress=threshold=0.1:ratio=2:attack=30:release=400[room]",
    "[voice]pan=stereo|c0=c0|c1=c0[vs]",
    "[vs][room]amix=inputs=2:normalize=0[mix]",
  ].join(";");
}

/** The voice's input to the mix: the recording's sound as one channel, (L + R) / 2 of the same 48 kHz stereo the mix splits. */
export const MID_FILTER = `aresample=${RATE},aformat=channel_layouts=stereo,pan=mono|c0=0.5*c0+0.5*c1`;
