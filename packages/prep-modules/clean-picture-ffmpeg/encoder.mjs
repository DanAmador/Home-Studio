// The HEVC encoder clean-picture asks ffmpeg for (561): VideoToolbox where the ffmpeg lists it (a Mac), libx265 anywhere else.
/** The encoder's arguments from `ffmpeg -hide_banner -encoders` (its listing) and the module's `quality` (1-100). */
export function encoderArgs(listing, quality) {
  if (/\bhevc_videotoolbox\b/.test(listing)) return ["-c:v", "hevc_videotoolbox", "-q:v", String(quality)];
  // quality 65 (about 8 Mb/s of 4K on VideoToolbox) is crf 23, x265's own default; 100 is crf 14, 1 is crf 40.
  const crf = Math.max(0, Math.min(51, Math.round(40 - quality * 0.26)));
  return ["-c:v", "libx265", "-crf", String(crf), "-preset", "medium"];
}
