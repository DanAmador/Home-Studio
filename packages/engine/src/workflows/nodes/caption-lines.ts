import type { Box, LineKind, LinesAnswer } from "@homestudio/contract/api";
import type { StepDef } from "../nodes";
import { cutSpan } from "./cut-span";
import { COMPOSITION_OR_CUT, actsOn, passOn, port, r3, schema, subject, text } from "./shared";

type PlacedLine = LinesAnswer["lines"][number];
type TimelineScene = { slot: string; start: number; seconds: number; scenes?: TimelineScene[] };

const EPS = 1e-6;

function flatScenes(scenes: readonly TimelineScene[] = []): Map<string, TimelineScene> {
  const out = new Map<string, TimelineScene>();
  for (const s of scenes) {
    out.set(s.slot, s);
    if (s.scenes) for (const [k, v] of flatScenes(s.scenes)) out.set(k, v);
  }
  return out;
}

function regionTarget(line: PlacedLine): { target: string | null; crop: Box } | null {
  const r = line.data?.region;
  if (typeof r === "string" && r.trim() !== "") return { target: r.trim(), crop: { x: 0, y: 0, w: 1, h: 1 } };
  if (r && typeof r === "object" && !Array.isArray(r)) {
    const b = r as Partial<Box>;
    if ([b.x, b.y, b.w, b.h].every((v) => typeof v === "number" && Number.isFinite(v)) && (b.w as number) > 0 && (b.h as number) > 0) {
      return { target: null, crop: { x: b.x as number, y: b.y as number, w: b.w as number, h: b.h as number } };
    }
  }
  return null;
}

const spanBounds = (l: PlacedLine): { at: number; until: number } => ({
  at: typeof l.at === "number" ? l.at : l.start,
  until: typeof l.until === "number" ? l.until : l.end,
});

const insideSpan = (l: PlacedLine, span: { from: number; to: number }): boolean => {
  const { at, until } = spanBounds(l);
  return until > at ? until > span.from + EPS && at < span.to - EPS : at >= span.from - EPS && at < span.to - EPS;
};

const captionLines: StepDef = {
  id: "caption-lines",
  name: "Caption lines",
  summary: "Puts captions and highlights on a composition's timed lines.",
  stage: "dress",
  version: "1.0.0",
  about:
    "Puts captions and highlights on a composition's timed lines. Reads the lines of the chosen kind over the composition or cut and sets one caption cue for each, plus a highlight cue on each action line that recorded a region.",
  takes: COMPOSITION_OR_CUT("caption the lines of"),
  makes: [port("composition", "composition", "The same composition, its lines captioned."), port("cut", "cut", "The same cut, its source's lines captioned over its range.")],
  params: schema({
    kind: { type: "string", enum: ["word", "action", "sound", "step"], default: "step", description: "Which line kind gets one caption cue each; step by default." },
    highlight: { type: "string", enum: ["action", "step", "word", "sound", "none"], default: "action", description: "Which line kind with a recorded region gets a highlight cue; none for no highlights." },
  }),
  lane: "instant",
  tool: "set_cue",
  cache: false,
  family: "shape",
  args: () => null,
  before: async (inputs, params, call) => {
    const it = subject(inputs);
    const name = actsOn(inputs);
    const span = it.kind === "cut" ? await cutSpan(it, call) : { from: 0, to: Infinity };
    const kind = (text(params.kind) ?? "step") as LineKind;
    const highlight = text(params.highlight) ?? "action";
    const kinds = highlight !== "none" && highlight !== kind ? `${kind},${highlight}` : kind;
    const answer = (await call("script_lines", { name, kinds })) as LinesAnswer;
    const inSpan = (answer.lines ?? []).filter((l) => l.slot && insideSpan(l, span));
    const captions = inSpan.filter((l) => l.kind === kind && l.text.trim() !== "");
    const highlights = highlight === "none" ? [] : inSpan.filter((l) => l.kind === highlight && regionTarget(l) !== null);
    if (captions.length === 0 && highlights.length === 0) return;

    const tl = (await call("timeline", { name })) as { scenes?: TimelineScene[] };
    const scenes = flatScenes(tl.scenes);
    const placeInScene = (l: PlacedLine, defaultDuration: number) => {
      const sc = l.slot ? scenes.get(l.slot) : undefined;
      if (!sc) return null;
      const { at, until } = spanBounds(l);
      const cFrom = Math.max(at, span.from, sc.start);
      const cTo = Math.min(until, span.to, sc.start + sc.seconds);
      const start = r3(cFrom - sc.start);
      let duration = r3(cTo - cFrom);
      if (duration <= 0 && defaultDuration > 0) duration = r3(Math.min(defaultDuration, sc.seconds - start, span.to - cFrom));
      return duration > 0 ? { slot: sc.slot, start, duration } : null;
    };

    for (const l of captions) {
      const placed = placeInScene(l, kind === "action" ? 1 : 0);
      if (!placed) continue;
      await call("set_cue", {
        name,
        slot: placed.slot,
        cue: {
          id: `${placed.slot}-caption-${l.id}`,
          kind: "caption",
          start: placed.start,
          duration: placed.duration,
          text: l.text,
          target: null,
          crop: { x: 0, y: 0, w: 1, h: 1 },
          pad: 0.25,
          textAt: "bottom",
        },
      });
    }

    for (const l of highlights) {
      const region = regionTarget(l);
      const placed = placeInScene(l, 1);
      if (!region || !placed) continue;
      await call("set_cue", {
        name,
        slot: placed.slot,
        cue: {
          id: `${placed.slot}-highlight-${l.id}`,
          kind: "highlight",
          start: placed.start,
          duration: placed.duration,
          text: "",
          target: region.target,
          crop: region.crop,
          pad: 0.25,
          textAt: "bottom",
        },
      });
    }
  },
  outputs: (_answer, inputs) => passOn(inputs),
};

export default captionLines;
