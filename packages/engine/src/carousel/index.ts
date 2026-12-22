import { mkdir, readdir, rm, stat, writeFile } from "node:fs/promises";
import { copyGsapTo } from "../offline";
import { scratchDir } from "../scratch";
import path from "node:path";
import { CAROUSEL_MAX_BYTES, CAROUSEL_SIZE, type StillsSettings } from "@homestudio/contract/carousel";
import type { CompositionDetail } from "@homestudio/contract/api";
import { placedLeaves } from "@homestudio/contract/scenes";
import { picture } from "../media";
import type { Compositions } from "../compositions/compositions";
import { hyperframesSnapshot, HYPERFRAMES_CLI } from "../compositions/check";
import type { Library } from "../library";
import type { StillsRenderer } from "../renders";
import { loadTracks, META } from "../tracks/body";
import { SLIDE_QUALITY, type Box, candidatesIn, cropFor, frameTo, inFrame, type Picked, pick, type Pose, type PoseReader, poseVision, shortlist } from "./frames";
import { CarouselError, type Panel, panelHeights, slidesOf, slidesPage, visiblePanels } from "./slides";

/**
 * The carousel format (workflows 250, 254): a short's caption groups become panels, the panels slides, each panel a frame
 * of the recording the short plays, and the slides are drawn by HyperFrames as 1080x1350 JPEGs beside a `stills.json` that
 * says what was picked and why. Frames come from the recording, not the rendered 9:16 video: no burned-in captions or cards.
 */

/** Writes `slide-01.jpg`… into `out` from the page in `folder`, one slide per second of it (`slidesPage`). */
export type SlideSnapper = (folder: string, count: number, out: string) => Promise<void>;

/** The pinned HyperFrames CLI's `snapshot` at the middle of each slide's second, its PNGs written as JPEG by sharp. */
export function hyperframesSnapper(): SlideSnapper {
  return async (folder, count, out) => {
    const shots = path.join(folder, "shots");
    await hyperframesSnapshot(folder, Array.from({ length: count }, (_, n) => n + 0.5), shots);
    const frames = (await readdir(shots)).filter((f) => /^frame-\d+-at-.*\.png$/.test(f)).sort();
    if (frames.length !== count) throw new CarouselError(`HyperFrames drew ${frames.length} of ${count} slides.`);
    for (const [n, frame] of frames.entries()) {
      try {
        await picture(path.join(shots, frame), path.join(out, `slide-${String(n + 1).padStart(2, "0")}.jpg`), { quality: SLIDE_QUALITY });
      } catch (error) {
        throw new Error(`ffmpeg couldn't write slide ${n + 1} as JPEG: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  };
}

export interface CarouselDeps {
  compositions: Pick<Compositions, "read">;
  library: Pick<Library, "root" | "realPath" | "read">;
  ffmpeg: string;
  /** Where pose-vision is built the first time. */
  cacheDir: string;
  /** Draws the slides; HyperFrames' by default, a test's own. */
  snap?: SlideSnapper;
  /** Reads body pose: pose-vision built into the cache by default; null for none (frames are picked by sharpness and motion alone). */
  pose?: PoseReader | null;
}

const r3 = (n: number) => Math.round(n * 1000) / 1000;
/** Candidate times are asked of pose-vision with the frames 0.1 s either side, for how fast the joints move. */
const SPEED_STEP = 0.1;
/** A laugh counts above this: the bar the default `laughs` query ships with. */
const LAUGH_BAR = 0.6;
/** The longest a reaction is looked for after a laugh's onset. */
const REACTION = 1.5;

interface Recording {
  file: string;
  width: number;
  height: number;
  seconds: number;
  /** Who is on stage in a stretch of the recording, in pixels (`personIn`); null where no region is found. */
  person(from: number, to: number): { p: string; box: Box } | null;
  /** The biggest laugh's onset inside [from, to], seconds of the recording. */
  laughOnset(from: number, to: number): number | null;
}

/**
 * The person of a stretch, in pixels of the upright picture (the people track's boxes are pixels, as the framer reads them): the region (any P) with the most rows in [from, to] seconds, the larger box on a tie; with no row in it,
 * the regions of the last row before it. The people module may split one comedian across P1 to P4, so no P is preferred.
 */
export function personIn(rows: { frame: number; regions?: unknown }[], fps: number, from: number, to: number): { p: string; box: Box } | null {
  let within = rows.filter((r) => r.frame >= Math.round(from * fps) && r.frame <= Math.round(to * fps));
  if (within.length === 0) within = rows.filter((r) => r.frame <= Math.round(from * fps)).slice(-1);
  const seen = new Map<string, { rows: number; box: Box }>();
  for (const r of within) {
    if (!r.regions || typeof r.regions !== "object") continue;
    for (const [p, box] of Object.entries(r.regions)) {
      if (!Array.isArray(box) || box.length !== 4) continue;
      const found = seen.get(p);
      seen.set(p, { rows: (found?.rows ?? 0) + 1, box: [box[0], box[1], box[2], box[3]] });
    }
  }
  const best = [...seen].sort(([, a], [, b]) => b.rows - a.rows || b.box[2] * b.box[3] - a.box[2] * a.box[3])[0];
  return best ? { p: best[0], box: best[1].box } : null;
}

/** A recording as the carousel reads it: the file, its size, who is where (the people track) and when it laughs (the sounds track). */
async function readRecording(deps: CarouselDeps, rec: string): Promise<Recording> {
  const file = await deps.library.realPath(rec);
  if (!file) throw new CarouselError(`The recording ${rec} isn't in the library, so its frames can't be cut.`);
  const info = await deps.library.read(rec);
  const loaded = await loadTracks(path.join(deps.library.root, rec.split("/")[0]!, META), rec, info.seconds);
  const regions = loaded.heads.find((h) => h.kind === "regions" && h.id === "regions") ?? loaded.heads.find((h) => h.kind === "regions");
  const film = regions ? loaded.bodies.get(regions.id) : undefined;
  const data = film?.kind === "regions" ? film.data : null;
  const width = Number(info.width ?? data?.width) || 0;
  const height = Number(info.height ?? data?.height) || 0;
  if (!width || !height) throw new CarouselError(`${rec} has no picture size to cut frames from.`);
  const rows = [...(data?.rows ?? [])].sort((a, b) => a.frame - b.frame);
  const sounds = loaded.heads.find((h) => h.kind === "curve" && h.labels.includes("Laughter"));
  const curve = sounds ? loaded.bodies.get(sounds.id) : undefined;
  return {
    file,
    width,
    height,
    seconds: info.seconds ?? loaded.seconds,
    person: (from, to) => personIn(rows, data?.fps || 30, from, to),
    laughOnset: (from, to) => {
      if (!sounds || sounds.kind !== "curve" || curve?.kind !== "curve") return null;
      const channel = sounds.labels.indexOf("Laughter") * sounds.frames;
      type Run = { onset: number; area: number };
      let best = null as Run | null;
      let run = null as Run | null;
      for (let f = 0; f <= sounds.frames; f++) {
        const t = sounds.start + f * sounds.hop;
        const v = f < sounds.frames && t >= from && t <= to ? curve.bytes[channel + f]! / 255 : 0;
        if (v >= LAUGH_BAR) run = { onset: run?.onset ?? t, area: (run?.area ?? 0) + v * sounds.hop };
        else if (run) {
          if (!best || run.area > best.area) best = run;
          run = null;
        }
      }
      return best ? r3(best.onset) : null;
    },
  };
}

/**
 * The short's caption groups as panels, each placed in the recording its scene plays: a second of the composition `t` in a scene is
 * `head + (t - start) x rate` of the recording. A panel's stretch is its group's less 0.1 s each end, and 0.3 s wider each side when under 0.6 s.
 * A group that plays over no recording (the look's end card) is no panel: it is listed in `left`, and the punchline is then the last that does play.
 */
export function panelsOf(detail: Pick<CompositionDetail, "captions" | "shotsInOrder">, seconds: (recording: string) => number): { panels: Panel[]; left: { id: string; text: string; why: string }[] } {
  const scenes = placedLeaves(detail.shotsInOrder).filter((s) => s.recording);
  const left: { id: string; text: string; why: string }[] = [];
  const panels: Panel[] = [];
  for (const g of detail.captions?.groups ?? []) {
    const scene = scenes.find((s) => g.start >= s.start - 1e-6 && g.start < s.start + s.seconds) ?? scenes.find((s) => g.end > s.start && g.start < s.start + s.seconds);
    if (!scene) {
      left.push({ id: g.words[0]!, text: g.text, why: `plays at ${g.start} s over no recording, so it has no frame to show` });
      continue;
    }
    const into = (t: number) => scene.head + (Math.min(Math.max(t, scene.start), scene.start + scene.seconds) - scene.start) * scene.rate;
    let from = into(g.start) + 0.1;
    let to = into(g.end) - 0.1;
    if (to - from < 0.6) [from, to] = [from - 0.3, to + 0.3];
    const length = seconds(scene.recording!);
    panels.push({ id: g.words[0]!, text: g.text, recording: scene.recording!, from: r3(Math.max(0, from)), to: r3(Math.min(length, Math.max(to, from))) });
  }
  return { panels, left };
}

/**
 * Where a panel's frame is looked for, in seconds of its recording: its own stretch, or for the punchline the reaction to the
 * laugh, 1.5 s from its onset, only when that laugh comes once its line has begun (320): an owner's punchline before the
 * biggest laugh's line never shows a frame from before it is said.
 */
export function frameWindow(panel: Panel, punchline: boolean, laughs: number | null, seconds: number): { from: number; to: number; reaction: boolean } {
  if (punchline && laughs !== null && laughs >= panel.from) return { from: laughs, to: Math.min(seconds, laughs + REACTION), reaction: true };
  return { from: panel.from, to: panel.to, reaction: false };
}

/** The carousel's stills renderer. */
export function carouselRenderer(deps: CarouselDeps): StillsRenderer {
  const snap = deps.snap ?? hyperframesSnapper();
  let pose: Promise<{ read: PoseReader } | { off: string }> | null = null;
  const poseReader = () => {
    if (deps.pose !== undefined) return Promise.resolve(deps.pose ? { read: deps.pose } : { off: "no pose reader was given" });
    return (pose ??= poseVision(path.join(deps.cacheDir, "pose-vision")));
  };
  return {
    version: HYPERFRAMES_CLI.split("@")[1] ?? HYPERFRAMES_CLI,
    async render({ composition, format, out, onProgress, signal, range }) {
      const read = await deps.compositions.read(composition);
      // A cut's slides (349): the caption groups that start in its range.
      const detail = range && read.captions ? { ...read, captions: { ...read.captions, groups: read.captions.groups.filter((g) => g.start >= range.from - 1e-6 && g.start < range.to) } } : read;
      const settings: StillsSettings = detail.formats.find((f) => f.id === format)?.stills ?? { perSlide: 3 };
      const recordings = new Map<string, Recording>();
      for (const s of placedLeaves(detail.shotsInOrder)) if (s.recording && !recordings.has(s.recording)) recordings.set(s.recording, await readRecording(deps, s.recording));
      const { panels: all, left } = panelsOf(detail, (rec) => recordings.get(rec)!.seconds);
      const panels = visiblePanels(all, settings);
      // R5: an override that names a caption group that is no longer there is dropped, and said so.
      const dropped = Object.keys(settings.panels ?? {}).filter((id) => !all.some((p) => p.id === id) && !left.some((p) => p.id === id));
      const first = panels[0];
      const laughs = first ? recordings.get(first.recording)!.laughOnset(Math.min(...panels.map((p) => p.from)), Math.max(...panels.map((p) => p.to)) + 5) : null;
      const slides = slidesOf(panels, settings, laughs);
      const reader = await poseReader();
      const work = await scratchDir("carousel");
      try {
        const images: string[][] = [];
        const picked: Record<string, unknown> = {};
        let done = 0;
        for (const [n, slide] of slides.entries()) {
          const heights = panelHeights(slide.panels.length);
          const before: { t: number; pose?: Pose }[] = [];
          images.push([]);
          for (const [i, panel] of slide.panels.entries()) {
            if (signal.aborted) throw new Error("Cancelled.");
            const rec = recordings.get(panel.recording)!;
            const { from, to, reaction } = frameWindow(panel, slide.punchline, laughs, rec.seconds);
            const who = rec.person(from, to);
            const person = who?.box ?? null;
            const asked = settings.panels?.[panel.id]?.time;
            let chosen: Picked;
            let notes: string | undefined;
            if (asked !== undefined) {
              chosen = { t: asked, how: "sharpest", scores: [] };
              const read = "read" in reader ? (await reader.read(rec.file, [asked], person)).find((p) => p.pose) : undefined;
              if (read) chosen.pose = read;
              notes = "the owner's frame";
            } else {
              // A box that is not inside the frame would make ffmpeg score nothing: the whole frame is scored instead.
              const scored = person ? inFrame(person, rec) : null;
              if (person && !scored) notes = "the person's box is outside the frame: scored the whole frame";
              let list = await candidatesIn(deps.ffmpeg, rec.file, from, to, scored, path.join(work, "scores"), signal).catch((error: unknown) => {
                notes = `no scores (${error instanceof Error ? error.message : String(error)}): the middle of the stretch`;
                return [];
              });
              if (list.length === 0) list = [{ t: r3((from + to) / 2), blur: 0, motion: 0 }];
              const short = shortlist(list);
              let poses: Map<number, Pose> | null = null;
              if ("read" in reader && short.length > 1) {
                const times = [...new Set(short.flatMap((c) => [c.t - SPEED_STEP, c.t, c.t + SPEED_STEP]).map((t) => r3(Math.max(0, t))))];
                poses = new Map((await reader.read(rec.file, times, person)).map((p) => [r3(p.t), p]));
              }
              chosen = pick(short, poses, before, reaction, (from + to) / 2);
            }
            before.push({ t: chosen.t, pose: chosen.pose });
            const neck = chosen.pose?.pose?.neck;
            const crop = cropFor(rec, neck ? [neck[0], neck[1]] : null, person, CAROUSEL_SIZE.width / heights[i]!, CAROUSEL_SIZE.width / 1.25);
            const file = `p-${n + 1}-${i + 1}.jpg`;
            await frameTo(deps.ffmpeg, rec.file, chosen.t, crop, { width: CAROUSEL_SIZE.width, height: heights[i]! }, path.join(work, file), signal);
            images[n]!.push(file);
            picked[panel.id] = { slide: n + 1, text: panel.text, recording: panel.recording, window: [from, to], person: who?.p ?? null, time: chosen.t, how: chosen.how, ...(notes ? { note: notes } : {}), crop, candidates: chosen.scores };
            onProgress(Math.round((++done / panels.length) * 80), "Picking frames");
          }
        }
        await copyGsapTo(work);
        await writeFile(path.join(work, "index.html"), slidesPage(slides, images));
        onProgress(85, "Drawing slides");
        await mkdir(out, { recursive: true });
        await snap(work, slides.length, out);
        const files = (await readdir(out)).filter((f) => /^slide-\d+\.jpg$/.test(f)).sort();
        if (files.length !== slides.length) throw new CarouselError(`${files.length} slides were drawn of ${slides.length}.`);
        let bytes = 0;
        for (const f of files) {
          const size = (await stat(path.join(out, f))).size;
          if (size >= CAROUSEL_MAX_BYTES) throw new CarouselError(`${f} is ${Math.round(size / 1024 / 1024)} MB and Instagram takes slides under 8 MB.`);
          bytes += size;
        }
        const stills = {
          version: 1,
          composition,
          format,
          size: CAROUSEL_SIZE,
          perSlide: settings.perSlide,
          // Without pose-vision the frames were picked by sharpness and motion alone.
          pose: "read" in reader ? "pose-vision" : `off: ${reader.off}`,
          laughOnset: laughs,
          slides: slides.map((s, n) => ({ file: files[n], punchline: s.punchline, panels: s.panels.map((p) => p.id) })),
          panels: picked,
          droppedOverrides: dropped,
          dropped: left,
        };
        await writeFile(path.join(out, "stills.json"), `${JSON.stringify(stills, null, 2)}\n`);
        return { files, bytes };
      } finally {
        await rm(work, { recursive: true, force: true });
      }
    },
  };
}
