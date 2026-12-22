import { runFile } from "../processes";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { encode, execTimed, MediaError, encodeTimeout, picture, still } from "../media";
import { programFile } from "../program-root";

/**
 * Which frame of a stretch of a recording a panel shows (workflows 250): candidates at 10 fps, scored by ffmpeg for
 * sharpness and motion, the best few read for body pose and eyes by pose-vision, and the crop of the frame the panel shows.
 */

/** A box in pixels of the frame: x, y, width, height. */
export type Box = [number, number, number, number];

export interface Candidate {
  t: number;
  /** ffmpeg's blurdetect: lower is sharper. */
  blur: number;
  /** The mean difference from the frame before: lower is stiller. */
  motion: number;
}

/** What pose-vision answers for one frame (`packages/prep-modules/pose-vision/README.md`); coordinates are in the whole frame's pixels. */
export interface Pose {
  t: number;
  error?: string;
  pose?: Record<string, [number, number, number]>;
  open?: number;
  quality?: number;
  face?: Box;
}

/** Reads the pose of frames of a video, inside a crop when given; the stills renderer takes none on a machine without pose-vision. */
export type PoseReader = (video: string, times: number[], crop: Box | null) => Promise<Pose[]>;

export const POSE_SOURCE = path.join(programFile("prepModules"), "pose-vision") + path.sep;

/**
 * pose-vision, built into `dir` the first time (`build.sh`, swiftc, about 3 s). Null with the reason when there is
 * none to run: not a Mac, no Swift, or the build failed.
 */
export async function poseVision(dir: string, platform: string = process.platform): Promise<{ read: PoseReader } | { off: string }> {
  if (platform !== "darwin") return { off: `pose-vision needs macOS (this is ${platform})` };
  const binary = path.join(dir, "pose-vision");
  if (!existsSync(binary)) {
    await mkdir(dir, { recursive: true });
    try {
      await execTimed("sh", [path.join(POSE_SOURCE, "build.sh"), dir], 120_000);
    } catch (error) {
      return { off: `pose-vision didn't build: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}` };
    }
  }
  return {
    read: (video, times, crop) =>
      new Promise((resolve, reject) => {
        const child = runFile(binary, [], { maxBuffer: 16 << 20, timeout: 120_000 }, (error, stdout) => {
          if (error) return reject(new Error(`pose-vision failed: ${error.message}`));
          try {
            resolve(JSON.parse(stdout) as Pose[]);
          } catch {
            reject(new Error("pose-vision didn't answer JSON."));
          }
        });
        child.stdin!.end(JSON.stringify({ video, times, ...(crop ? { crop } : {}) }));
      }),
  };
}

/** The values a `metadata=print` file holds for a key, by the frame's time: `pts_time:1.2` then `key=value` lines. */
function printed(text: string, key: string): Map<number, number> {
  const out = new Map<number, number>();
  let at = NaN;
  for (const line of text.split("\n")) {
    const time = /pts_time:([\d.]+)/.exec(line);
    if (time) at = Number(time[1]);
    const value = line.startsWith(`${key}=`) ? Number(line.slice(key.length + 1)) : NaN;
    if (Number.isFinite(value) && Number.isFinite(at)) out.set(at, value);
  }
  return out;
}

const r3 = (n: number) => Math.round(n * 1000) / 1000;

/** A file path as a filter option inside a filtergraph: escaped for the option, then for the graph (a drive's colon, a quote, a comma). */
const inGraph = (file: string) => file.replace(/[\\:']/g, (c) => `\\${c}`).replace(/[\\',;[\]]/g, (c) => `\\${c}`);

/** A box cut down to the frame, in even pixels (what ffmpeg's crop takes); null when none of it is inside the frame. */
export function inFrame(box: Box, frame: { width: number; height: number }): Box | null {
  const even = (n: number) => Math.floor(n / 2) * 2;
  const x = Math.min(Math.max(0, even(box[0])), frame.width);
  const y = Math.min(Math.max(0, even(box[1])), frame.height);
  const w = even(Math.min(box[0] + box[2], frame.width) - x);
  const h = even(Math.min(box[1] + box[3], frame.height) - y);
  return w >= 2 && h >= 2 ? [x, y, w, h] : null;
}

/**
 * The candidates of a stretch: one every 0.1 s, each frame's blur and motion over `box` (the person's crop; the whole frame
 * when null), in one ffmpeg pass. `work` is a scratch folder for ffmpeg's two small answer files.
 */
export async function candidatesIn(ffmpeg: string, video: string, from: number, to: number, box: Box | null, work: string, signal?: AbortSignal): Promise<Candidate[]> {
  await mkdir(work, { recursive: true });
  const [bx, by, bw, bh] = (box ?? [0, 0, 0, 0]).map((n) => Math.max(0, Math.round(n / 2) * 2));
  const crop = box ? `crop=${Math.max(2, bw!)}:${Math.max(2, bh!)}:${bx}:${by},` : "";
  const blurFile = path.join(work, "blur.txt");
  const motionFile = path.join(work, "motion.txt");
  const graph =
    `[0:v]fps=10,${crop}scale=480:-2,split=2[a][b];` +
    `[a]blurdetect,metadata=mode=print:key=lavfi.blur:file=${inGraph(blurFile)}[x];` +
    `[b]tblend=all_mode=difference,signalstats,metadata=mode=print:key=lavfi.signalstats.YAVG:file=${inGraph(motionFile)}[y]`;
  try {
    await encode(ffmpeg, ["-v", "error", "-y", "-ss", String(r3(from)), "-t", String(r3(to - from)), "-i", video, "-filter_complex", graph, "-map", "[x]", "-f", "null", "-", "-map", "[y]", "-f", "null", "-"], { timeoutMs: encodeTimeout(to - from), signal });
  } catch (error) {
    if (!(error instanceof MediaError) || error.message === "Cancelled.") throw error;
    throw new Error(`ffmpeg couldn't score the frames of ${path.basename(video)} at ${from} s: ${error.message.trim().split("\n").slice(-2).join(" ")}`);
  }
  const blur = printed(await readFile(path.join(work, "blur.txt"), "utf8").catch(() => ""), "lavfi.blur");
  const motion = printed(await readFile(path.join(work, "motion.txt"), "utf8").catch(() => ""), "lavfi.signalstats.YAVG");
  await rm(path.join(work, "blur.txt"), { force: true });
  await rm(path.join(work, "motion.txt"), { force: true });
  return [...blur].map(([t, b]) => ({ t: r3(from + t), blur: b, motion: motion.get(t) ?? 0 })).sort((a, b) => a.t - b.t);
}

/** The shortlist: the top quarter by motion dropped, the sharpest half of the rest kept, at most `max` of them. */
export function shortlist(candidates: Candidate[], max = 6): Candidate[] {
  const byMotion = [...candidates].sort((a, b) => a.motion - b.motion);
  const calm = byMotion.slice(0, Math.max(1, Math.ceil(byMotion.length * 0.75)));
  const sharp = calm.sort((a, b) => a.blur - b.blur).slice(0, Math.max(1, Math.ceil(calm.length / 2)));
  return sharp.slice(0, max);
}

const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / (v.length || 1);
const median = (v: number[]) => [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)] ?? 0;
const z = (v: number[]) => {
  const m = mean(v);
  const s = Math.sqrt(mean(v.map((x) => (x - m) ** 2))) || 1;
  return v.map((x) => (x - m) / s);
};

const joint = (p: Pose | undefined, name: string) => p?.pose?.[name];
const shoulders = (p: Pose | undefined) => {
  const a = joint(p, "leftShoulder");
  const b = joint(p, "rightShoulder");
  return a && b ? Math.hypot(a[0] - b[0], a[1] - b[1]) || 1 : 1;
};

/** How active the arms are, in shoulder widths: the more active wrist's distance from the neck, and its lift above the elbow. */
function energy(p: Pose | undefined): number {
  const neck = joint(p, "neck");
  if (!neck) return 0;
  const unit = shoulders(p);
  return Math.max(
    0,
    ...(["left", "right"] as const).map((side) => {
      const wrist = joint(p, `${side}Wrist`);
      const elbow = joint(p, `${side}Elbow`);
      if (!wrist) return 0;
      return Math.hypot(wrist[0] - neck[0], wrist[1] - neck[1]) / unit + (elbow ? 0.5 * Math.max(0, (elbow[1] - wrist[1]) / unit) : 0);
    }),
  );
}

/** How far the nose, wrists and elbows moved between two frames, in shoulder widths. */
function travel(a: Pose | undefined, b: Pose | undefined): number | null {
  const names = ["nose", "leftWrist", "rightWrist", "leftElbow", "rightElbow"].filter((n) => joint(a, n) && joint(b, n));
  if (names.length === 0) return null;
  return mean(names.map((n) => Math.hypot(joint(a, n)![0] - joint(b, n)![0], joint(a, n)![1] - joint(b, n)![1]))) / shoulders(a);
}

/** How far apart two poses are, in shoulder widths: the mean distance of the joints both have. */
export function poseDistance(a: Pose, b: Pose): number {
  const names = Object.keys(a.pose ?? {}).filter((n) => joint(b, n));
  if (names.length === 0) return Infinity;
  return mean(names.map((n) => Math.hypot(joint(a, n)![0] - joint(b, n)![0], joint(a, n)![1] - joint(b, n)![1]))) / shoulders(a);
}

/** A pose this close to the one before it on the slide is a repeat. */
const REPEAT = 0.25;
/** Two picks of one slide are at least this far apart in time. */
export const APART = 0.5;

export interface Picked {
  t: number;
  /** How it was picked, for stills.json. */
  how: "apex" | "reaction" | "sharpest" | "farthest";
  pose?: Pose;
  scores: { t: number; blur: number; motion: number; apex?: number; open?: number; quality?: number }[];
}

/**
 * The frame of a panel. With poses (the shortlist's, each with the poses 0.1 s either side for speed): eyes below the
 * shortlist's median openness, or no face, are passed over unless that leaves none; the gesture's apex (arm energy
 * high, joints still) ranks them; the sharpest of the top three wins. A pose within `REPEAT` of the one before it on
 * the slide, or a time within `APART` of an earlier pick, is passed over for the next best; when every candidate is
 * that close the one farthest in time from the earlier pick wins. A reaction (the punchline) ranks by face quality and arm
 * energy instead. Without poses: the sharpest of the shortlist, nearest the stretch's middle.
 * ponytail: the thresholds are 249's v2 prototype's, tried on two sets of one comedian, not tuned.
 */
export function pick(list: Candidate[], poses: Map<number, Pose> | null, before: { t: number; pose?: Pose }[], reaction: boolean, middle: number): Picked {
  const scores: Picked["scores"] = list.map((c) => ({ t: c.t, blur: c.blur, motion: c.motion }));
  const sharp = (items: Candidate[]) => [...items].sort((a, b) => a.blur - b.blur || Math.abs(a.t - middle) - Math.abs(b.t - middle));
  const far = list.filter((c) => before.every((b) => Math.abs(c.t - b.t) >= APART));
  const free = far.length > 0 ? far : list;
  if (!poses || poses.size === 0) return { t: sharp(free)[0]!.t, how: far.length > 0 ? "sharpest" : "farthest", scores };
  const at = (t: number) => poses.get(r3(t));
  const seen = free.filter((c) => at(c.t)?.face);
  const eyes = seen.filter((c) => (at(c.t)!.open ?? 0) >= median(seen.map((s) => at(s.t)!.open ?? 0)));
  const pool = eyes.length > 0 ? eyes : seen.length > 0 ? seen : free;
  const fresh = pool.filter((c) => !before.some((b) => b.pose && at(c.t) && poseDistance(at(c.t)!, b.pose) < REPEAT));
  const ranked = fresh.length > 0 ? fresh : pool;
  const e = z(ranked.map((c) => energy(at(c.t))));
  const s = z(ranked.map((c) => mean([travel(at(c.t - 0.1), at(c.t)), travel(at(c.t), at(c.t + 0.1))].filter((v): v is number => v !== null))));
  const q = z(ranked.map((c) => at(c.t)?.quality ?? 0));
  const score = ranked.map((c, i) => (reaction ? e[i]! + q[i]! : e[i]! - s[i]!));
  ranked.forEach((c, i) => Object.assign(scores.find((x) => x.t === c.t)!, { apex: r3(score[i]!), open: at(c.t)?.open, quality: at(c.t)?.quality }));
  const top = ranked.map((c, i) => ({ c, v: score[i]! })).sort((a, b) => b.v - a.v).slice(0, 3).map((x) => x.c);
  const chosen = sharp(top)[0]!;
  // Every candidate was close to what came before: the one farthest in time from it.
  const all = fresh.length === 0 && far.length === 0 && before.length > 0;
  const farthest = all ? [...list].sort((a, b) => Math.min(...before.map((x) => Math.abs(b.t - x.t))) - Math.min(...before.map((x) => Math.abs(a.t - x.t))))[0]! : null;
  const t = farthest ? farthest.t : chosen.t;
  return { t, how: farthest ? "farthest" : reaction ? "reaction" : "apex", pose: at(t), scores };
}

/**
 * Where the panel's picture is cut from the frame, in pixels: `aspect` wide per high, centred across on the neck, 62% of the way down (the person's box when pose
 * found none), at least `minWidth` pixels wide unless the frame is narrower, so a panel is enlarged little (1.25 times for 1080 wide).
 */
export function cropFor(frame: { width: number; height: number }, neck: [number, number] | null, person: Box | null, aspect: number, minWidth: number): Box {
  let w = Math.min(frame.width, minWidth);
  let h = w / aspect;
  if (h > frame.height) {
    h = frame.height;
    w = h * aspect;
  }
  const [cx, cy] = neck ?? (person ? [person[0] + person[2] / 2, person[1] + person[3] * 0.25] : [frame.width / 2, frame.height / 2]);
  const x = Math.min(Math.max(0, cx - w / 2), frame.width - w);
  // The neck sits low in the crop so the face has the top two-thirds.
  const y = Math.min(Math.max(0, cy - h * 0.62), frame.height - h);
  const even = (n: number) => Math.max(2, Math.floor(n / 2) * 2);
  return [Math.floor(x), Math.floor(y), even(w), even(h)];
}

/** JPEG quality of a carousel slide and its frames (about what ffmpeg's -q:v 2 gave); a slide stays far under the 8 MB cap. */
export const SLIDE_QUALITY = 92;

/** Cuts a crop of the frame at `t` into a JPEG `width` wide. */
export async function frameTo(ffmpeg: string, video: string, t: number, crop: Box, size: { width: number; height: number }, out: string, signal?: AbortSignal): Promise<void> {
  try {
    // ffmpeg only grabs the frame (lossless, so the crop and resize lose nothing twice); sharp crops, resizes and writes the JPEG.
    const grab = `${out}.${process.pid}.grab.png`;
    try {
      await still(ffmpeg, video, r3(t), grab, { signal });
      await picture(grab, out, { crop, size, quality: SLIDE_QUALITY });
    } finally {
      await rm(grab, { force: true });
    }
  } catch (error) {
    throw new Error(`ffmpeg couldn't cut the frame of ${path.basename(video)} at ${t} s: ${error instanceof Error ? error.message : String(error)}`);
  }
}
