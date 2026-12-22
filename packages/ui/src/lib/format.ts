/** `m:ss`, or `h:mm:ss` past an hour. */
export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

/** SMPTE-style `mm:ss:ff` for a frame of a clip at `fps`. */
export function timecode(frame: number, fps: number): string {
  const f = Math.max(0, Math.round(frame));
  const per = Math.max(1, Math.round(fps));
  const seconds = Math.floor(f / per);
  const mm = String(Math.floor(seconds / 60)).padStart(2, "0");
  const ss = String(seconds % 60).padStart(2, "0");
  const ff = String(f % per).padStart(2, "0");
  return `${mm}:${ss}:${ff}`;
}

/** The one list of formats a composition can add, by the size HomeStudio renders them at; the Export dialog, the project sheet and the Add a format pick all read it. */
export const FORMATS = [
  { id: "16x9", label: "16:9", width: 1920, height: 1080 },
  { id: "9x16", label: "9:16", width: 1080, height: 1920 },
  { id: "1x1", label: "1:1", width: 1080, height: 1080 },
  { id: "4x5", label: "4:5", width: 1080, height: 1350 },
] as const;

/** The one list of languages, by BCP 47 tag; the language quick picks and the languages the Voice panel offers to add read it. */
export const LANGUAGES: readonly string[] = ["en", "de", "es", "fr", "it", "pt", "nl", "ja", "zh", "ko"];

const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));

/** `16:9`, `9:16`, `5:4`; for shapes that don't reduce to small numbers, the nearest familiar one or a decimal. */
export function aspectLabel(width: number, height: number): string {
  const g = gcd(width, height);
  const [w, h] = [width / g, height / g];
  if (w <= 21 && h <= 21) return `${w}:${h}`;
  const known: [number, string][] = [[16 / 9, "16:9"], [9 / 16, "9:16"], [4 / 3, "4:3"], [3 / 4, "3:4"], [5 / 4, "5:4"], [4 / 5, "4:5"], [1, "1:1"]];
  const r = width / height;
  const near = known.find(([k]) => Math.abs(k - r) / k < 0.02);
  return near ? near[1] : `${r.toFixed(2)}:1`;
}

/** `4K`, `1080p`, or `WxH`. Orientation is the aspect label's job. */
export function sizeLabel(width: number, height: number): string {
  const long = Math.max(width, height);
  const short = Math.min(width, height);
  if (long === 3840 && short === 2160) return "4K";
  if (long === 1920 && short === 1080) return "1080p";
  if (long === 1280 && short === 720) return "720p";
  return `${width}×${height}`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let v = bytes / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) (v /= 1024), i++;
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${units[i]}`;
}

export function relativeTime(iso: string, now: number = Date.now()): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return iso;
  const s = Math.round((now - t) / 1000);
  if (s < 0) return "in the future";
  if (s < 60) return "just now";
  const units: [number, string][] = [[60, "min"], [3600, "h"], [86400, "d"], [86400 * 30, "mo"], [86400 * 365, "y"]];
  let best = "just now";
  for (let i = 0; i < units.length; i++) {
    const [size, name] = units[i]!;
    if (s >= size) best = `${Math.floor(s / size)} ${name} ago`;
  }
  return best;
}

/** `2026-09-30 20:41`, in the viewer's time zone. */
export function formatDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** `1 Nov 12:27`, in the viewer's time zone. */
export function shortDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getDate()} ${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getMonth()]} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** A value as it reads in a parameter table: strings bare, everything else as JSON. */
export function formatValue(v: unknown): string {
  if (typeof v === "string") return v;
  return JSON.stringify(v);
}

/** 17189281 → "16.4 MB". */
export function bytes(n: number): string {
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}
