// Pure helpers for cut-out.screen-ffmpeg (ticket 804): cloth colour detection on sampled RGB24 border pixels,
// stretch bounds validation, and ffmpeg chromakey + despill + VP9-alpha argument building.

export const SAMPLE_WIDTH = 160;
export const SAMPLE_HEIGHT = 90;

/** Minimum fraction of border pixels that must match a green or blue cloth to accept the recording as keyed. */
export const MIN_CLOTH_RATIO = 0.3;

/** Normalizes "#00b140", "00b140", or "0x00b140" to "0x00b140". */
export function normalizeHexColor(raw) {
  const hex = String(raw).replace(/^(0x|#)/i, "").toLowerCase();
  if (!/^[0-9a-f]{6}$/.test(hex)) throw new Error(`Invalid hex colour: ${JSON.stringify(raw)}`);
  return `0x${hex}`;
}

/** Formats RGB (0..255) as "0xrrggbb". */
export function rgbToHex(r, g, b) {
  const c = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
  return `0x${c(r)}${c(g)}${c(b)}`;
}

/** Infers whether an explicit hex colour is a green or blue screen for despill. */
export function screenTypeFromHex(hexColor) {
  const hex = normalizeHexColor(hexColor).slice(2);
  const g = parseInt(hex.slice(2, 4), 16);
  const b = parseInt(hex.slice(4, 6), 16);
  return b > g ? "blue" : "green";
}

/** Converts RGB (0..255) to HSV: h in [0, 360), s in [0, 1], v in [0, 1]. */
export function rgbToHsv(r, g, b) {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  const v = max / 255;
  const s = max === 0 ? 0 : delta / max;
  let h = 0;
  if (delta > 0) {
    if (max === r) h = 60 * (((g - b) / delta) % 6);
    else if (max === g) h = 60 * ((b - r) / delta + 2);
    else h = 60 * ((r - g) / delta + 4);
    if (h < 0) h += 360;
  }
  return { h, s, v };
}

function median(values) {
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

/**
 * Inspects the top, left, and right border strips of one or more sampled RGB24 frames (width x height)
 * to find a green or blue cloth behind the person and read its median RGB colour.
 *
 * Returns `{ found: true, screen: "green" | "blue", color: "0xrrggbb", ratio }`
 * or `{ found: false, ratio, reason }`.
 */
export function detectClothColor(frames, width = SAMPLE_WIDTH, height = SAMPLE_HEIGHT, preferred = "auto") {
  const leftEnd = Math.max(1, Math.ceil(width * 0.15));
  const rightStart = Math.min(width - 1, Math.floor(width * 0.85));
  const topEnd = Math.max(1, Math.ceil(height * 0.15));
  const frameBytes = width * height * 3;

  let total = 0;
  const greenR = [], greenG = [], greenB = [];
  const blueR = [], blueG = [], blueB = [];

  for (const buf of frames) {
    if (!buf || buf.length < frameBytes) continue;
    for (let y = 0; y < height; y++) {
      const inTop = y < topEnd;
      for (let x = 0; x < width; x++) {
        if (!inTop && x >= leftEnd && x < rightStart) continue;
        total++;
        const i = (y * width + x) * 3;
        const r = buf[i];
        const g = buf[i + 1];
        const b = buf[i + 2];
        const { h, s, v } = rgbToHsv(r, g, b);
        if (s >= 0.25 && v >= 0.15) {
          if (h >= 75 && h <= 165 && g - Math.max(r, b) >= 18) {
            greenR.push(r);
            greenG.push(g);
            greenB.push(b);
          } else if (h >= 195 && h <= 265 && b - Math.max(r, g) >= 18) {
            blueR.push(r);
            blueG.push(g);
            blueB.push(b);
          }
        }
      }
    }
  }

  if (total === 0) {
    return { found: false, ratio: 0, reason: "Could not read any picture frames from the chosen stretch to detect a green or blue cloth." };
  }

  const greenRatio = greenR.length / total;
  const blueRatio = blueR.length / total;

  let screen;
  let ratio;
  let rArr, gArr, bArr;

  if (preferred === "green") {
    screen = "green";
    ratio = greenRatio;
    rArr = greenR; gArr = greenG; bArr = greenB;
  } else if (preferred === "blue") {
    screen = "blue";
    ratio = blueRatio;
    rArr = blueR; gArr = blueG; bArr = blueB;
  } else if (greenRatio >= blueRatio) {
    screen = "green";
    ratio = greenRatio;
    rArr = greenR; gArr = greenG; bArr = greenB;
  } else {
    screen = "blue";
    ratio = blueRatio;
    rArr = blueR; gArr = blueG; bArr = blueB;
  }

  if (ratio < MIN_CLOTH_RATIO) {
    const asked = preferred === "auto" ? "green or blue" : preferred;
    return {
      found: false,
      ratio,
      reason: `No ${asked} cloth found behind the person in the chosen stretch (only ${Math.round(ratio * 100)}% of the frame edges matched a ${asked} screen). Record in front of a green or blue cloth to cut yourself out with ffmpeg.`,
    };
  }

  return {
    found: true,
    screen,
    color: rgbToHex(median(rArr), median(gArr), median(bArr)),
    ratio,
  };
}

/** Resolves and validates the chosen stretch `[from, to]` against the recording's total duration. */
export function resolveStretch(from, to, totalSeconds) {
  const start = typeof from === "number" && Number.isFinite(from) ? from : 0;
  if (start < 0) return { error: `Invalid stretch: 'from' (${start} s) cannot be negative.` };
  if (typeof to === "number" && Number.isFinite(to)) {
    if (to <= start) return { error: `Invalid stretch: 'to' (${to} s) must be greater than 'from' (${start} s).` };
  }
  if (typeof totalSeconds === "number" && Number.isFinite(totalSeconds) && totalSeconds > 0) {
    if (start >= totalSeconds) {
      return { error: `Invalid stretch: 'from' (${start} s) is past the end of the recording (${totalSeconds.toFixed(2)} s).` };
    }
    const end = typeof to === "number" && Number.isFinite(to) ? Math.min(to, totalSeconds) : totalSeconds;
    return { from: start, duration: Math.max(0, end - start) };
  }
  const duration = typeof to === "number" && Number.isFinite(to) ? to - start : null;
  return { from: start, duration };
}

/** Picks up to 3 evenly spaced sample timestamps inside the chosen stretch. */
export function sampleTimestamps(from, duration) {
  if (typeof duration !== "number" || !Number.isFinite(duration) || duration <= 0.2) return [from];
  return [from + duration * 0.15, from + duration * 0.5, from + duration * 0.85];
}

/** Builds the ffmpeg arguments to key, despill, and encode a VP9 WebM with alpha for the chosen stretch. */
export function buildKeyArgs({ input, output, from, duration, color, screen, similarity, blend, crf }) {
  const vf = `chromakey=color=${color}:similarity=${similarity}:blend=${blend},despill=type=${screen},format=yuva420p`;
  const args = ["-nostdin", "-hide_banner", "-loglevel", "error", "-progress", "pipe:1", "-nostats", "-y"];
  if (from > 0) args.push("-ss", String(from));
  args.push("-i", input);
  if (duration !== null && duration > 0) args.push("-t", String(duration));
  args.push(
    "-map", "0:v:0",
    "-an", "-sn", "-dn",
    "-vf", vf,
    "-c:v", "libvpx-vp9",
    "-pix_fmt", "yuva420p",
    "-b:v", "0",
    "-crf", String(crf),
    "-deadline", "realtime",
    "-cpu-used", "5",
    "-row-mt", "1",
    "-auto-alt-ref", "0",
    "-f", "webm",
    output,
  );
  return args;
}
