import type { StepDef } from "../nodes";

import { COMPOSITION_OR_CUT, port, schema, sourceOfCut, subject } from "./shared";

const review: StepDef = {
  id: "review",
  name: "Your review",
  summary: "Waits until you approve the cut or composition.",
  stage: "review",
  version: "1.3.0",
  about:
    "Waits until you approve the cut or composition. Parks the item until the owner approves the composition, or the cut (a range of its source, which the Cuts lane shows with its Review): Continue approves it, a reject rejects it, and a cut's state says so. A cut this run made that the owner approved or rejected on the Cuts lane while the run still worked on it is answered already: it goes on, or ends, without waiting. Only this makes `approved`, so nothing that posts can be wired without one. With `already_approved` set to pass, a cut the owner approved already (in an earlier Review or on the Cuts lane, read from its source when the run starts) goes through without asking again; a composition has no approval of its own and always waits.",
  takes: COMPOSITION_OR_CUT("look at"),
  makes: [port("approved", "approved", "The composition, once the owner said yes; for a cut its source, `data.cut` the cut.")],
  params: schema({
    already_approved: { enum: ["ask", "pass"], default: "ask", description: "`ask` always waits for the owner; `pass` lets a cut he approved already through, so a run that follows another Review (Publish after Finish shorts) doesn't ask twice." },
  }),
  lane: "none",
  tool: null,
  cache: false,
  family: "gate",
  // `data.approved` is stamped by the conductor from the cut's source when the run starts (497), never taken from the caller.
  parks: (inputs, params) => !(params.already_approved === "pass" && !Array.isArray(inputs.cut) && inputs.cut?.data?.approved === true),
  args: () => ({}),
  // The cut's state is set approved by the conductor, as the run's (`cutState`).
  outputs: (_answer, inputs) => {
    const it = subject(inputs);
    return { approved: it.kind === "cut" ? { kind: "approved", id: sourceOfCut(it), data: { cut: it.id, ...(it.data?.name ? { name: it.data.name } : {}) } } : { kind: "approved", id: it.id } };
  },
};

export default review;
