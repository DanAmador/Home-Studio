import type { Recording } from "@homestudio/contract/api";
import { freeName, shortName } from "@/components/studio/bands";
import { api } from "@/lib/api";
import { FORMATS } from "@/lib/format";

/** With more videos than this an edit starts empty: a pile that long is picked from, not played end to end. */
export const START_WITH = 10;

/** The shape an edit of a video starts at: wide for a wide one or none, else the upright or square one nearest its own. */
export function shapeFor(first: Partial<Pick<Recording, "width" | "height">> | undefined): (typeof FORMATS)[number] {
  const { width, height } = first ?? {};
  if (!width || !height || width > height) return FORMATS[0];
  const off = (f: { width: number; height: number }) => Math.abs(Math.log((f.width / f.height) * (height / width)));
  return [...FORMATS].sort((a, b) => off(a) - off(b))[0]!;
}

/**
 * Start editing (855): a new edit in the project, named after it, with its videos on the timeline in the order given when there are
 * up to ten. The first gives the shape: when its size isn't known yet, that one video is read. All or nothing: when a video can't go
 * in, the edit just made goes too, and the refusal says which video. Answers its name.
 */
export async function startEdit(project: string, videos: readonly (Pick<Recording, "path"> & Partial<Pick<Recording, "width" | "height">>)[]): Promise<string> {
  const taken = new Set((await api.compositions()).map((c) => c.name));
  const first = videos[0];
  const { width, height } = shapeFor(first && first.width === undefined ? await api.recording(first.path) : first);
  // Said to be a film: one of a single video would else be read as a show to cut clips from.
  const { name } = await api.newComposition({ name: freeName(shortName(project), taken), title: project, project, role: "film", shots: [], width, height });
  if (videos.length === 0 || videos.length > START_WITH) return name;
  try {
    await api.addRecordings(name, { recordings: videos.map((v) => ({ recording: v.path })) });
  } catch (error) {
    await api.deleteComposition(name).catch(() => undefined);
    throw error;
  }
  return name;
}
