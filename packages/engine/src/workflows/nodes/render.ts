import type { StepDef } from "../nodes";


import { approvedCut, jobsIn, one, port, renderRef, schema, sourceOfCut, subject, text } from "./shared";

/** A render of what it is given, quality `draft` to look at or `delivery` for the final (494: Draft render is this with `draft`). Only a draft may skip a Review. */
const render: StepDef = {
  id: "render",
  was: ["draft-render"],
  name: "Export",
  summary: "Exports a composition or cut as video in each format.",
  stage: "export",
  shows: "render",
  version: "1.4.0",
  about:
    "Exports a composition or cut as video in each format. Renders a composition to MP4, one render per format; a cut straight from its source, from its start to its end, named after it (`render_cut`). Quality `draft` is quick, for looking at in a run, and needs no review first; `looks` and `delivery` (the default) render what a Review approved, so wire its approved composition or cut in.",
  takes: [
    { ...port("approved", "approved", "An approved composition or cut: what `looks` and `delivery` render."), optional: true },
    { ...port("composition", "composition", "A composition to render as a draft, with no review."), optional: true },
    { ...port("cut", "cut", "Or a cut (a range of its source) to render as a draft, with no review."), optional: true },
  ],
  makes: [port("render", "render", "The renders, one per format.", true)],
  params: schema({
    format: { type: "string", pattern: "^\\d+x\\d+$", description: "The format's id, from the composition's formats (9x16); every one of them when left out (a cut's own, 9x16 when its source has it)." },
    quality: { enum: ["draft", "looks", "delivery"], default: "delivery", description: "`draft` is quick and needs no review, `looks` for judging, `delivery` the final: both of those need an approved composition or cut." },
    full: { type: "boolean", default: false, description: "Render at the composition's own size (4K for a 2160x3840 one); off, a video bigger than 1080p comes out at a short edge of 1080. Only when the owner asks: 4K fills his disk." },
  }),
  lane: "renderer",
  tool: "render",
  toolFor: (inputs) => (inputs.approved ? (approvedCut(inputs) ? "render_cut" : "render") : subject(inputs).kind === "cut" ? "render_cut" : "render"),
  // A delivery is reused as it was; a draft never is (it is a look at the cut as it is now).
  cache: true,
  uncached: (params) => params.quality === "draft",
  family: "out",
  refuses: (params, wired, open) => (params.quality === "draft" || open.includes("quality") || wired.includes("approved") ? null : "A render that isn't a draft needs a Review before it: wire its approved composition or cut into it, or set quality to draft."),
  args: (inputs, params) => {
    const quality = params.quality ?? "delivery";
    const formats = { ...(text(params.format) ? { formats: [params.format] } : {}), ...(params.full === true ? { full: true } : {}) };
    if (inputs.approved) {
      const cut = approvedCut(inputs);
      if (cut) return { name: one(inputs, "approved").id, id: cut, quality, ...formats };
      return { composition: one(inputs, "approved").id, quality, ...formats };
    }
    if (quality !== "draft") throw new Error("A render that isn't a draft needs a Review before it: wire its approved composition or cut into it, or set quality to draft.");
    const it = subject(inputs);
    if (it.kind === "cut") return { name: sourceOfCut(it), id: it.id, quality, ...formats };
    return { composition: it.id, quality, ...formats };
  },
  // The tool answers the jobs queued; once a job ended, its own record has the render's id.
  outputs: (answer) => ({ render: jobsIn(answer).map(renderRef("render")) }),
};

export default render;
