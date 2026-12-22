import type { FormatNeeds, FormatNeedsCase, FramingScene, LostSpan } from "@homestudio/contract/api";

/**
 * Which of a composition's clips a format needs a pass of (spec 2026-10-15 tall camera, Goals 6–8):
 * a clip of a producer's film made at a size (its manifest's `size`) is filmed again through the
 * format's view; a pass whose case has changed since is outdated. Pure.
 */

const params = (m: Record<string, unknown> | null | undefined): Record<string, unknown> | null =>
  m && typeof m.parameters === "object" && m.parameters !== null ? (m.parameters as Record<string, unknown>) : null;

/** Whether a film was made at a size, so another format can film its case at its own. */
export function filmableAtSize(manifest: Record<string, unknown> | null | undefined): boolean {
  const p = params(manifest);
  return !!p && "size" in p;
}

/**
 * Whether a pass was filmed with other values than the case holds now (`want`: its fixed values under its own); false when either isn't known.
 * `ignore` names values the pass sets itself (its view's, `size`, `lens`): they differ from the case's by design.
 */
export function passOutdated(want: Record<string, unknown> | null, passManifest: Record<string, unknown> | null | undefined, ignore: ReadonlySet<string> = new Set()): boolean {
  const got = params(passManifest);
  if (!want || !got) return false;
  return Object.entries(want).some(([k, v]) => !ignore.has(k) && JSON.stringify(got[k]) !== JSON.stringify(v));
}

/**
 * What a format other than the composition's own needs of a composition's game footage (from `framing`): one row per case
 * however many clips play it, with whether its pass plays, is needed or outdated, and where Auto's crop loses the action meanwhile.
 * A clip with no case is a row of its own (`uncased`); it, a still, and a cased clip whose film has no size are framed by crop.
 */
export function needsOf(scenes: readonly FramingScene[], format: string): FormatNeeds {
  const byRef = new Map<string, FormatNeedsCase>();
  const footage: FormatNeedsCase[] = [];
  const crop: FormatNeeds["crop"] = [];
  for (const scene of scenes) {
    for (const el of scene.elements) {
      if (el.kind !== "footage") continue;
      const clip = { slot: scene.slot, element: el.element ?? "", label: el.label };
      const media = el.media ?? "clip";
      const lost = el.losesAction?.[format] ?? [];
      const pass = el.pass?.[format] ?? null;
      const cropped = () => crop.push({ ...clip, media, target: el.formats[format]?.target ?? null });
      if (media === "still") {
        cropped();
        continue;
      }
      if (!el.ref) {
        footage.push({ ref: "", clips: [clip], state: "uncased", pass: null, losesAction: [...lost] });
        cropped();
        continue;
      }
      // Cased, but its film has no size and no pass was filmed anyway: only a crop frames it.
      if (!pass && !el.needsPass?.[format]) {
        cropped();
        continue;
      }
      let row = byRef.get(el.ref);
      if (!row) {
        row = { ref: el.ref, clips: [], state: "needs", pass: null, losesAction: [] };
        byRef.set(el.ref, row);
        footage.push(row);
      }
      row.clips.push(clip);
      row.losesAction.push(...lost);
      if (pass) {
        row.pass = pass.shot;
        // Outdated only for a clip filmable at a size: a pass of one whose film has no size is never a Film all target.
        row.state = (pass.outdated && el.needsPass?.[format]) || row.state === "outdated" ? "outdated" : "plays";
      }
    }
  }
  for (const row of footage) row.losesAction.sort((a: LostSpan, b: LostSpan) => a.from - b.from);
  return { format, footage, crop };
}
