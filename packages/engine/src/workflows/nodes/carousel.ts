import type { StepDef } from "../nodes";


import { approvedCut, jobsIn, messageOf, one, port, renderRef, schema } from "./shared";

const carousel: StepDef = {
  id: "carousel",
  name: "Export a carousel",
  summary: "Exports an approved clip as slide images with captions.",
  stage: "export",
  version: "1.4.0",
  about: "Exports an approved clip as slide images with captions. Renders an approved short to a carousel: a folder of 1080x1350 JPEG slides in Exports, the short's caption groups three to a slide (more on each when a long short would make more than Instagram's 20 slides) and its payoff line (the owner's pick, else the line before the loudest reaction the recording's sounds hear) alone on the last, each over a frame of the recording. An approved cut's slides are its source's caption groups from its start to its end. The composition (a cut's source) gets a stills format (`add_format` with kind `stills`) first when it has none.",
  takes: [port("approved", "approved", "An approved short or cut.")],
  makes: [port("stills", "stills", "The render of the slides, `<format>/<id>` in Exports.")],
  params: schema({ quality: { enum: ["draft", "looks", "delivery"], default: "delivery", description: "Recorded with the render; slides are drawn the same at each." } }),
  lane: "renderer",
  tool: "render",
  toolFor: (inputs) => (approvedCut(inputs) ? "render_cut" : "render"),
  cache: true,
  family: "out",
  needs: { tracks: ["pose"], without: "stills are picked without body pose" },
  args: (inputs, params) => {
    const cut = approvedCut(inputs);
    if (cut) return { name: one(inputs, "approved").id, id: cut, quality: params.quality ?? "delivery", formats: ["4x5"] };
    return { composition: one(inputs, "approved").id, quality: params.quality ?? "delivery", formats: ["4x5"] };
  },
  // A short cut by cut-bits has none yet; one it has already is fine.
  before: async (inputs, _params, call) => {
    await call("add_format", { name: one(inputs, "approved").id, width: 1080, height: 1350, kind: "stills" }).catch((error: unknown) => {
      if (!/renders in 4x5 already/.test(messageOf(error))) throw error;
    });
  },
  outputs: (answer) => ({ stills: renderRef("stills")(jobsIn(answer)[0]!) }),
};

export default carousel;
