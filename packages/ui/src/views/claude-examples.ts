/**
 * What to ask, by job: the examples on the Work with Claude page. Each stands alone (nothing is picked when it is sent from
 * there) and names the tools that do it, which the page's test looks up in the engine's own list.
 */
export type Example = { ask: string; tools: string[] };

export const JOBS: { job: string; examples: Example[] }[] = [
  {
    job: "Find moments",
    examples: [
      { ask: "Find the five strongest moments in this edit and propose each one as a cut.", tools: ["script", "add_cut"] },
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
