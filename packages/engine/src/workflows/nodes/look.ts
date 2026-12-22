import type { StepDef } from "../nodes";
import { COMPOSITION_OR_CUT, given, passOn, port, schema, sourceOfCut, subject, text } from "./shared";

const LOOK_VERSION = "1.4.0";

const look: StepDef = {
  id: "look",
  name: "Apply a look",
  summary: "Dresses a composition in a brand's captions and end card.",
  stage: "dress",
  version: LOOK_VERSION,
  about:
    "Dresses a composition in a brand's captions and end card. Dresses a composition in a brand kit's look: the caption rail, a name tag for who is on screen and an end card, and a title card only when `title` is given (a segment's title can give its payoff away, so none is taken from it). With no brand named it does nothing, and the composition passes through as it is. " +
    "A cut (a range of its source) is dressed when it renders, with nothing copied into its source: its captions in the brand's style, no title card and no tag (the title, the name tag's words, the call and `cards` are a composition's only, left out for a cut), and the brand's end card after it only when `endSeconds` says how long.",
  takes: COMPOSITION_OR_CUT("dress"),
  makes: [port("composition", "composition", "The same composition, dressed."), port("cut", "cut", "The same cut, dressed when it renders.")],
  params: schema(
    {
      brand: { type: "string", minLength: 1, description: "The brand kit's id, from `brands`; left out, the composition passes through undressed." },
      title: { type: "string", description: "The title card's title; left out, no title card (never the segment's: it can give the payoff away). A composition's only." },
      performer: { type: "string", description: "Who is on screen, as written. Leave out unless known: it is never guessed. A composition's only." },
      call: { type: "string", description: "The end card's call to action; the brand's own when left out. A composition's only." },
      cards: { type: "boolean", default: true, description: "False for a composition with title and end cards of its own. A composition's only." },
      endSeconds: { type: "number", minimum: 0, maximum: 10, description: "How long the end card plays, 0.5 to 10 s. On a cut, 0 or left out puts no end card on; on a composition, the look's own 2.5 s when left out." },
    },
  ),
  lane: "instant",
  tool: "apply_look",
  toolFor: (inputs) => (subject(inputs).kind === "cut" ? "set_cut_look" : "apply_look"),
  cache: false,
  family: "shape",
  // No brand, no look: the tool is not called (a caption-only look would need a style of its own; the rail's is already on).
  args: (inputs, params, at) => {
    const it = subject(inputs);
    if (!text(params.brand)) return null;
    // A cut's look is the range's, put on at render (514): the source is the whole show, and its own look stays as it is.
    if (it.kind === "cut") return { name: sourceOfCut(it), id: it.id, ...given(params, ["brand", "endSeconds"]), ...(at ? { run: at.run, item: at.item, node: `look@${LOOK_VERSION}` } : {}) };
    const { endSeconds } = params;
    return { name: it.id, ...given(params, ["brand", "title", "performer", "call", "cards"]), ...(typeof endSeconds === "number" && endSeconds >= 0.5 ? { endSeconds } : {}) };
  },
  outputs: (_answer, inputs) => passOn(inputs),
};

export default look;
