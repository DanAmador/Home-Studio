import type { Inputs, StepDef } from "../nodes";
import { cutSpan } from "./cut-span";

import { COMPOSITION_OR_CUT, actsOn, given, messageOf, one, passOn, port, recordingSource, schema, subject } from "./shared";

/** The composition a run of a recording's tracks acts on, found in `before`, read in `outputs` (524). */
const wholeOf = new WeakMap<Inputs, { kind: "composition"; id: string; data: { recording: string } }>();
const hasSubject = (inputs: Inputs) => !!inputs.composition || !!inputs.cut;

const whoSaidNode: StepDef = {
  id: "who-said",
  name: "Who said each line",
  summary: "Matches faces and voices to decide who said each word.",
  stage: "read",
  shows: "who",
  version: "1.2.0",
  about:
    "Matches faces and voices to decide who said each word. Decides who said each word by matching faces to the voice, where Name speakers only names whole voices and prep's Speakers part only splits the sound into S1, S2. It weighs each face scored against the voice's own sound, how like each person's voice the word sounds (voices learned over the whole recording from the stretches the face model is sure of, so a voice is a person wherever they stand) and the diarization label, joined with a cost for changing speaker mid-sentence; lines the vote is unsure of are decided by Claude from the transcript. The answer is the voice's `who-said` track, one person a word, which Plan shots reads. For a cut, over its range of its source. Slow: about half the stretch's length. With nobody to hear (no people or words) it passes through unchanged.",
  takes: [...COMPOSITION_OR_CUT("find who said each word of"), { ...port("tracks", "tracks", "Or a recording's tracks (a Prep's): the whole recording, once, before clips are picked; wrapped into a composition that plays it whole. Also what a step after waits on."), optional: true }],
  makes: [port("composition", "composition", "The same composition, its voice's words given their speakers."), port("cut", "cut", "The same cut, its source's words given their speakers over its range."), port("tracks", "tracks", "The tracks it was given, so the step after reads them once the speakers are found.")],
  params: schema({
    language: { type: "string", default: "", description: "The language the words are in, as Claude is told (German)." },
    join: { type: "number", minimum: 0, maximum: 1, default: 0.5, description: "How alike two clusters of stretches must sound to be one voice (mean cosine)." },
  }),
  lane: "instant",
  tool: "who_said",
  cache: false,
  family: "analyse",
  needs: { os: ["darwin"], programs: ["swift"], models: ["Light-ASD (a Python with torch)"], tracks: ["people", "speaking"], without: "Nobody to hear: passes through" },
  args: () => null,
  before: async (inputs, params, call) => {
    let [name, span] = [hasSubject(inputs) ? actsOn(inputs) : "", {}];
    if (!hasSubject(inputs)) {
      const recording = one(inputs, "tracks").id;
      name = (await recordingSource(recording, call)).name;
      wholeOf.set(inputs, { kind: "composition", id: name, data: { recording } });
    } else if (subject(inputs).kind === "cut") span = await cutSpan(subject(inputs), call);
    await call("who_said", { name, ...span, ...given(params, ["language", "join"]) }).catch((error: unknown) => {
      if (!/Nobody to hear/.test(messageOf(error))) throw error;
    });
  },
  outputs: (_answer, inputs) => ({ ...(hasSubject(inputs) ? passOn(inputs) : { composition: wholeOf.get(inputs)! }), ...(inputs.tracks ? { tracks: one(inputs, "tracks") } : {}) }),
};

export default whoSaidNode;
