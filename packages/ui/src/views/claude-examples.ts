/**
 * What to ask, by job: the examples on the Work with Claude page. Each stands alone (nothing is picked when it is sent from
 * there) and names the tools that do it, which the page's test looks up in the engine's own list.
 */
export type Example = { ask: string; tools: string[] };

export const JOBS: { job: string; examples: Example[] }[] = [
  {
    job: "Find moments",
    examples: [
      { ask: "Find the five strongest parts of this edit and propose each one as a clip.", tools: ["script", "add_cut"] },
      { ask: "List every place where someone talks about money, with the time.", tools: ["script_lines"] },
      { ask: "Which two minutes would work best as a short? Tell me why before you change anything.", tools: ["script"] },
    ],
  },
  {
    job: "Cut",
    examples: [
      { ask: "Take out the ums, the false starts and the long pauses.", tools: ["cut_words"] },
      { ask: "Shorten the first minute to 20 seconds and keep the point.", tools: ["cut_range"] },
      { ask: "Move the best line to the very start, as a hook.", tools: ["split_scene", "set_scene_order"] },
    ],
  },
  {
    job: "Captions",
    examples: [
      { ask: "Check the captions for misheard names and words, and fix them.", tools: ["lines", "edit_word"] },
      { ask: "Show numbers as figures in the captions: 15% instead of fifteen percent.", tools: ["edit_captions"] },
      { ask: "Break the captions into shorter groups, so each one reads at a glance.", tools: ["edit_captions"] },
    ],
  },
  {
    job: "Look",
    examples: [
      { ask: "Make a vertical version and keep whoever is talking in the frame.", tools: ["add_format", "follow_speakers"] },
      { ask: "Zoom in slowly on the most important line.", tools: ["set_camera"] },
      { ask: "Put my brand's colours, fonts and title card on this edit.", tools: ["brands", "apply_look"] },
    ],
  },
  {
    job: "Sound",
    examples: [
      { ask: "Clean up the sound of every cut in this edit.", tools: ["cuts", "clean_sound"] },
      { ask: "Lower the music whenever someone speaks.", tools: ["edit_audio_track"] },
      { ask: "Fade the music out over the last three seconds.", tools: ["edit_audio_clip"] },
    ],
  },
  {
    job: "Languages",
    examples: [
      { ask: "Add Spanish and translate every caption and title.", tools: ["add_language", "set_line"] },
      { ask: "Shorten the Spanish captions that are too long to read in time.", tools: ["lines", "set_line"] },
      { ask: "List every line that has no translation yet.", tools: ["lines"] },
    ],
  },
  {
    job: "Export",
    examples: [
      { ask: "Look through this edit for text that is cut off or covered, and tell me what you find.", tools: ["snapshot"] },
      { ask: "Export this edit in every shape and language it has.", tools: ["render"] },
      { ask: "Tell me why the last export failed, then try it again.", tools: ["exports", "retry_render"] },
    ],
  },
];

const of = (job: string, n: number): Example => JOBS.find((j) => j.job === job)!.examples[n]!;

/** What is picked in the edit, as far as the panel's examples tell it apart. */
export type Picked = "words" | "range" | "clip" | "nothing";

/** Four requests for an empty panel (862), by what is picked. Each is sent with what it is about. */
export const PANEL: Record<Picked, Example[]> = {
  words: [
    { ask: "Take out the words I picked and close the gap.", tools: ["cut_words"] },
    { ask: "Check the words I picked for misheard names, and fix them.", tools: ["edit_word"] },
    { ask: "Zoom in slowly while the words I picked are said.", tools: ["set_camera"] },
    { ask: "Propose a clip that starts on the words I picked.", tools: ["add_cut"] },
  ],
  range: [
    { ask: "Take out the ums and the long pauses in the range I marked.", tools: ["cut_words"] },
    { ask: "Shorten the range I marked to half its length and keep the point.", tools: ["cut_range"] },
    { ask: "Put a title over the start of the range I marked that sums it up.", tools: ["set_cue"] },
    { ask: "Propose the range I marked as a clip that starts and ends on whole sentences.", tools: ["add_cut"] },
  ],
  clip: [
    { ask: "Take the long pauses out of the clip I picked.", tools: ["cut_words"] },
    { ask: "Zoom in slowly on the clip I picked.", tools: ["set_camera"] },
    { ask: "Play the clip I picked one and a half times as fast.", tools: ["set_scene_speed"] },
    { ask: "Put a title on the clip I picked that says what it is about.", tools: ["set_cue"] },
  ],
  nothing: [of("Cut", 0), of("Cut", 2), of("Captions", 0), of("Find moments", 0)],
};
