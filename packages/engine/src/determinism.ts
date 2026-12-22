import { readdir, readFile, rm, stat } from "node:fs/promises";
import { scratchDir } from "./scratch";
import path from "node:path";
import type { ColumnDrift, DeterminismReport, FilmComparison } from "@homestudio/contract/api";
import { encode, encodeTimeout } from "./media";
import { groupShots, placeShots } from "./shot-case";

/**
 * Does a recipe film the same twice (issue #49)? A case filmed again lands beside its first film
 * (`<case>-2`, `<case>-3`…, see `enqueueAgain`); this compares each later film with the first. The data
 * tracks match when every number is within `number` (1 mm, positions being metres), every box within
 * `box` pixels and everything else is equal; the clips when their SSIM is at least `ssim`. It names no
 * producer's columns: every column is compared, and the report says which ones drift.
 */

export const TOLERANCE = { number: 0.001, box: 1, ssim: 0.99 } as const;
export type Tolerance = DeterminismReport["tolerance"];

type Row = Record<string, unknown>;

/** A row's values by column, nested objects flattened (`regions.p1`), so a box is one column. */
function flat(row: Row, prefix = "", out: Record<string, unknown> = {}): Record<string, unknown> {
  for (const [k, v] of Object.entries(row)) {
    const name = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === "object" && !Array.isArray(v)) flat(v as Row, name, out);
    else out[name] = v;
  }
  return out;
}

/** How far apart two values are: a number for numbers and boxes, Infinity for values that aren't the same kind, 0 for equal ones. */
function distance(a: unknown, b: unknown): { by: number; box: boolean } {
  if (typeof a === "number" && typeof b === "number") return { by: Math.abs(a - b), box: false };
  if (Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x) => typeof x === "number") && b.every((x) => typeof x === "number")) {
    return { by: Math.max(0, ...a.map((x, i) => Math.abs((x as number) - (b[i] as number)))), box: true };
  }
  return { by: JSON.stringify(a) === JSON.stringify(b) ? 0 : Infinity, box: false };
}

/** The columns that drift between two data tracks, compared row by row (by `frame` where rows have one). */
export function driftOf(rowsA: Row[], rowsB: Row[], tolerance: Tolerance = TOLERANCE): ColumnDrift[] {
  const byFrame = (rows: Row[]) => new Map(rows.map((r, i) => [typeof r.frame === "number" ? r.frame : i, flat(r)]));
  const a = byFrame(rowsA);
  const b = byFrame(rowsB);
  const drift = new Map<string, ColumnDrift>();
  for (const [frame, ra] of a) {
    const rb = b.get(frame);
    if (!rb) continue;
    for (const name of new Set([...Object.keys(ra), ...Object.keys(rb)])) {
      const { by, box } = distance(ra[name], rb[name]);
      if (by <= (box ? tolerance.box : tolerance.number)) continue;
      const d = drift.get(name) ?? { name, rows: 0, most: null, firstFrame: frame };
      d.rows++;
      d.firstFrame = Math.min(d.firstFrame, frame);
      if (Number.isFinite(by)) d.most = Math.max(d.most ?? 0, by);
      drift.set(name, d);
    }
  }
  return [...drift.values()].sort((x, y) => x.firstFrame - y.firstFrame || x.name.localeCompare(y.name));
}

/** ffmpeg's `ssim` filter's per-frame lines (`n:1 Y:… All:0.998 (27.1)`): the mean, the worst and where. */
export function parseSsim(text: string): { ssim: number; worst: number; worstFrame: number; frames: number } | null {
  const frames = [...text.matchAll(/^n:(\d+)\b.*?\bAll:([\d.]+)/gm)].map((m) => ({ n: Number(m[1]), all: Number(m[2]) }));
  if (frames.length === 0) return null;
  const worst = frames.reduce((w, f) => (f.all < w.all ? f : w));
  return { ssim: frames.reduce((s, f) => s + f.all, 0) / frames.length, worst: worst.all, worstFrame: worst.n - 1, frames: frames.length };
}

/** SSIM of two clips, frame by frame, as ffmpeg measures it. */
async function ssimOf(ffmpeg: string, clipA: string, clipB: string): Promise<string> {
  // The per-frame lines go to a file (stats_file=- would print them on stdout, which encode doesn't keep); its path is escaped twice: once for the filter's options, once for the graph they are written in (a Windows path has a colon).
  const dir = await scratchDir("ssim");
  const stats = path.join(dir, "ssim.log");
  try {
    const file = stats.replaceAll("\\", "/").replace(/[:'\\]/g, "\\$&").replace(/[\\'[\],;]/g, "\\$&");
    await encode(ffmpeg, ["-nostats", "-i", clipA, "-i", clipB, "-lavfi", `[0:v][1:v]ssim=stats_file=${file}`, "-f", "null", "-"], { timeoutMs: 10 * 60_000 });
    return await readFile(stats, "utf8");
  } catch (error) {
    throw new Error((error as Error).message.trim().split("\n").pop() || "ffmpeg failed");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function rowsOf(folder: string): Promise<Row[]> {
  const parsed = JSON.parse(await readFile(path.join(folder, "data.json"), "utf8")) as unknown;
  const rows = Array.isArray(parsed) ? parsed : ((parsed as { rows?: unknown }).rows ?? []);
  if (!Array.isArray(rows)) throw new Error("its data.json holds no rows");
  return rows as Row[];
}

/**
 * Two films of one case, compared. Through two views (`views`, ADR 0003) it's a view check: the camera
 * moves only what is seen, so the data tracks must match, and the pictures, which differ by design, aren't compared.
 */
export async function compareFilms(shotsDir: string, a: string, b: string, ffmpeg: string, tolerance: Tolerance = TOLERANCE, views?: { a: string | null; b: string | null }): Promise<FilmComparison> {
  const fa = path.join(shotsDir, a);
  const fb = path.join(shotsDir, b);
  let data: FilmComparison["data"];
  try {
    const [ra, rb] = await Promise.all([rowsOf(fa), rowsOf(fb)]);
    const drift = driftOf(ra, rb, tolerance);
    data = { rowsA: ra.length, rowsB: rb.length, drift, passed: drift.length === 0 && ra.length === rb.length };
  } catch (error) {
    data = { error: `Couldn't read the data tracks: ${(error as Error).message}` };
  }
  let frames: FilmComparison["frames"];
  const acrossViews = views !== undefined && views.a !== views.b;
  if (acrossViews) frames = { skipped: `filmed through two views (${views.a ?? "none"}, ${views.b ?? "none"}): only their data tracks must match` };
  else try {
    const measured = parseSsim(await ssimOf(ffmpeg, path.join(fa, "clip.mp4"), path.join(fb, "clip.mp4")));
    frames = measured ? { ...measured, passed: measured.ssim >= tolerance.ssim } : { error: "ffmpeg measured no frames." };
  } catch (error) {
    frames = { error: `Couldn't compare the clips: ${(error as Error).message}` };
  }
  const passed = "passed" in data && data.passed && ("skipped" in frames || ("passed" in frames && frames.passed));
  return { a, b, data, frames, ...(views ? { views } : {}), passed };
}

/**
 * A case's films in a shots folder: its first film, then the later ones in order. Only clips count. A
 * take's shots are each their clip's films of the case (`placeShots`, HomeStudio#88), named `<group>/<case> · <clip>`.
 */
export async function filmsOf(shotsDir: string, experiments?: string[]): Promise<{ case: string; recipe: string | null; films: string[]; parameters: Record<string, unknown>[] }[]> {
  const groups = experiments?.length ? [...experiments] : (await readdir(shotsDir, { withFileTypes: true }).catch(() => [])).filter((e) => e.isDirectory()).map((e) => e.name);
  const out: { case: string; recipe: string | null; films: string[]; parameters: Record<string, unknown>[] }[] = [];
  for (const group of groups.sort()) {
    const shots = await groupShots(shotsDir, group);
    const manifests = new Map(shots.map((s) => [s.folder, s.manifest as { recipe?: unknown; parameters?: Record<string, unknown> } | null]));
    // `<case>-2` is a later film only beside its first; alone, it's a case of that name.
    const cases = new Map<string, { film: number; folder: string }[]>();
    for (const [folder, p] of placeShots(shots, new Set())) {
      const key = p.clip === null ? p.case : `${p.case} · ${p.clip}`;
      cases.set(key, [...(cases.get(key) ?? []), { film: p.film, folder }]);
    }
    for (const [key, films] of [...cases].sort(([a], [b]) => a.localeCompare(b))) {
      const clips: string[] = [];
      const parameters: Record<string, unknown>[] = [];
      let recipe: string | null = null;
      for (const t of films.sort((x, y) => x.film - y.film || x.folder.localeCompare(y.folder))) {
        const manifest = manifests.get(t.folder) ?? null;
        const hasClip = await stat(path.join(shotsDir, group, t.folder, "clip.mp4")).then(
          (st) => st.isFile(),
          () => false,
        );
        if (!manifest || typeof manifest !== "object" || !hasClip) continue;
        recipe ??= typeof manifest.recipe === "string" ? manifest.recipe : null;
        clips.push(`${group}/${t.folder}`);
        parameters.push(manifest.parameters ?? {});
      }
      if (clips.length) out.push({ case: `${group}/${key}`, recipe, films: clips, parameters });
    }
  }
  return out;
}

/** The report: every case with two films or more, each later film against the first. */
/**
 * The view a film was filmed through: the experiment's view whose values its manifest holds, by name;
 * null when it matches none. Without views, undefined: every film is the same view.
 */
export function viewOf(parameters: Record<string, unknown>, views: Record<string, Record<string, unknown>> | undefined): string | null | undefined {
  if (!views || Object.keys(views).length === 0) return undefined;
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  for (const [name, values] of Object.entries(views)) if (Object.entries(values).every(([k, v]) => same(parameters[k], v))) return name;
  return null;
}

export async function determinismReport(
  producer: string,
  shotsDir: string,
  ffmpeg: string,
  experiments?: string[],
  tolerance: Tolerance = TOLERANCE,
  /** An experiment's views by name (ADR 0003), so films through two views are a view check. */
  viewsOf: (experiment: string) => Record<string, Record<string, unknown>> | undefined = () => undefined,
): Promise<DeterminismReport> {
  const report: DeterminismReport = { producer, at: new Date().toISOString(), tolerance: { ...tolerance }, cases: [], once: [], file: null };
  for (const c of await filmsOf(shotsDir, experiments)) {
    if (c.films.length < 2) {
      report.once.push(c.case);
      continue;
    }
    const [first, ...later] = c.films as [string, ...string[]];
    const views = viewsOf(c.case.split("/")[0]!);
    const viewAt = (i: number) => viewOf(c.parameters[i] ?? {}, views);
    const comparisons: FilmComparison[] = [];
    for (const [i, film] of later.entries()) {
      const a = viewAt(0);
      const b = viewAt(i + 1);
      comparisons.push(await compareFilms(shotsDir, first, film, ffmpeg, tolerance, a === undefined || b === undefined ? undefined : { a, b }));
    }
    report.cases.push({ case: c.case, recipe: c.recipe, comparisons, passed: comparisons.every((x) => x.passed) });
  }
  return report;
}

const n3 = (n: number) => (Math.round(n * 10000) / 10000).toString();

/** The report as Markdown, for the store and for people: which recipes don't film the same, and where they drift. */
export function reportMarkdown(r: DeterminismReport): string {
  const failing = r.cases.filter((c) => !c.passed);
  const lines = [
    `# Determinism: ${r.producer}, ${r.at.slice(0, 16).replace("T", " ")}`,
    "",
    `Each later film of a case against its first. Data rows match within ${r.tolerance.number} (1 mm) for numbers and ${r.tolerance.box} px for boxes; clips at SSIM ≥ ${r.tolerance.ssim}.`,
    "",
    r.cases.length
      ? `**${r.cases.length - failing.length} of ${r.cases.length} cases film the same.** ${r.once.length} filmed only once: ${r.once.join(", ") || "none"}.`
      : `**No case has two films yet**: film each again to compare (${r.once.length} filmed once: ${r.once.join(", ") || "none"}).`,
    "",
  ];
  if (failing.length) {
    lines.push("## Don't film the same", "");
    const recipes = [...new Set(failing.map((c) => c.recipe ?? "(no recipe)"))];
    lines.push(`Recipes: ${recipes.join(", ")}.`, "");
  }
  for (const c of r.cases) {
    lines.push(`### ${c.passed ? "✓" : "✗"} ${c.case}${c.recipe ? ` (${c.recipe.split("/").pop()})` : ""}`, "");
    for (const x of c.comparisons) {
      const frames = "error" in x.frames ? x.frames.error : "skipped" in x.frames ? `view check, ${x.frames.skipped}` : `SSIM ${n3(x.frames.ssim)}, worst ${n3(x.frames.worst)} at frame ${x.frames.worstFrame} (${x.frames.frames} frames)`;
      lines.push(`- **${x.b}** against ${x.a}: ${frames}.`);
      if ("error" in x.data) lines.push(`  - ${x.data.error}`);
      else {
        if (x.data.rowsA !== x.data.rowsB) lines.push(`  - ${x.data.rowsA} rows against ${x.data.rowsB}.`);
        if (x.data.drift.length === 0) lines.push("  - Data: every column within tolerance.");
        for (const d of x.data.drift.slice(0, 12)) lines.push(`  - \`${d.name}\` drifts on ${d.rows} rows from frame ${d.firstFrame}${d.most !== null ? `, by up to ${n3(d.most)}` : ""}.`);
        if (x.data.drift.length > 12) lines.push(`  - and ${x.data.drift.length - 12} more columns.`);
      }
    }
    lines.push("");
  }
  return lines.join("\n");
}
