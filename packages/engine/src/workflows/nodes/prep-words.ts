/** What a prep module is called on screen and what it does in one plain line: the manifest names the model, the screens say the job. A module with no entry here shows its manifest's name. */
export const PREP_WORDS: Record<string, { name: string; summary: string }> = {
  "sections.claude": { name: "Ask Claude: split into sections", summary: "Splits the transcript into titled sections." },
  "probe.ffprobe": { name: "Probe", summary: "Reads the recording's length, size and streams." },
  "audio.ffmpeg": { name: "Sound", summary: "Extracts the recording's sound for analysis." },
  "peaks.ffmpeg": { name: "Waveform", summary: "Draws the recording's waveform." },
  "words.parakeet": { name: "Words", summary: "Writes down the spoken words with their times." },
  "audio-events.soundanalysis": { name: "Sound events", summary: "Finds laughter, applause, speech and music in the sound." },
  "speakers.sherpa": { name: "Speakers", summary: "Splits the voice track into who speaks when." },
  "people-boxes.vision": { name: "People boxes", summary: "Finds where people stand in the picture." },
  "people.bytetrack": { name: "People", summary: "Follows each person through the recording." },
  "speaking.light-asd": { name: "Active speaker", summary: "Scores which face on screen is speaking." },
  "clean-sound.dpdfnet": { name: "Clean sound", summary: "Separates the voice and removes room noise, once per recording." },
  "clean-picture.ffmpeg": { name: "Better picture", summary: "Cleans noise and brightens a dark room, once per recording." },
  "cut-out.screen-ffmpeg": { name: "Cut out screen", summary: "Keys out a green or blue cloth into a see-through WebM for a chosen stretch." },
  "cut-out.person-vision": { name: "Cut out person", summary: "Cuts out the person on a Mac with Apple Vision, with no green cloth." },
  "cut-out.corridorkey": { name: "Cut out with CorridorKey", summary: "Runs your own CorridorKey 2.0 on an NVIDIA card and turns its ProRes 4444 into a see-through WebM." },
};
