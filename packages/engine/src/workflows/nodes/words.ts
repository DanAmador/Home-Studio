import type { Inputs, Ref, StepDef } from "../nodes";

import { COMPOSITION_OR_CUT, WORDS_OUT, passOn, port, readWords, schema, wordsRead } from "./shared";

/** What `voice_words` answers, as a `words` value per scene of the stretch, with the cut or composition passed on. */
const wordsOut = (answer: unknown, inputs: Inputs): Inputs => {
  const { heard, scenes } = answer as { heard: boolean; scenes: { slot: string; recording: string; from: number; to: number; shift: number; rate?: number; words: unknown[] }[] };
  return { ...passOn(inputs), words: scenes.map((sc): Ref => ({ kind: "words", id: `${sc.recording}@${sc.from}-${sc.to}`, data: { ...sc, heard } })) };
};

/** Inspects-runs 460: the voice's words over a stretch, as transcribed (or, with `heard`, where each line's voice is heard), a step of its own so a run shows them. */
const wordsNode: StepDef = {
  id: "words",
  was: ["first-word-times"],
  name: "Words",
  summary: "Reads the spoken words with their start and end times.",
  stage: "read",
  shows: "words",
  version: "1.1.0",
  about:
    "Reads the spoken words with their start and end times. Reads the words of the voice over a cut (or a whole composition), each with its start and end, so a run shows what was heard and when: as the transcriber placed them, or with Heard on, as the captions and the camera use them, each line's first word starting where its voice is really heard rather than where the transcriber stretched it back over a pause or a noise (a word that moved keeps its transcriber's times beside it). Reads only: it passes the cut on unchanged. To transcribe again, run the recording's prep with its words step forced first.",
  takes: COMPOSITION_OR_CUT("read the words of"),
  makes: [port("composition", "composition", "The same composition."), port("cut", "cut", "The same cut."), WORDS_OUT("as transcribed, or with Heard on, each line's first word where its voice is heard")],
  params: schema({ heard: { type: "boolean", default: false, description: "On: each line's first word where its voice is heard, as the captions and the camera read them. Off: as the transcriber placed them." } }),
  lane: "instant",
  tool: "voice_words",
  cache: false,
  family: "analyse",
  args: () => null,
  before: (inputs, params, call) => readWords(params.heard === true)(inputs, params, call),
  outputs: (_answer, inputs) => wordsOut(wordsRead.get(inputs), inputs),
};

export default wordsNode;
