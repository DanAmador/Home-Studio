import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AudioLines, Captions, Mic, Trash2 } from "lucide-react";
import type { AudioClip, AudioFile, AudioTrack, CompositionDetail } from "@homestudio/contract/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { api } from "@/lib/api";
import { dbText, MUSIC, VOICE } from "./audio-lane";
import { NumberBox } from "./cue-inspector";
import { Panel } from "./shell";
import { useSimpleShow } from "./studio-context";
import type { EditByHand } from "./use-hand-edits";

/**
 * A picked audio clip or track, field by field (HomeStudio#103): a clip's place, its trim in its file,
 * its gain and fades; a track's name, fader, mute, solo, and whether it's a voice or ducks under one.
 * Effects and envelopes past these are HyperFrames' own attributes on the clip (`data-fx-chain`,
 * `data-automation`), for HyperFrames Studio or the compose agent.
 */

type Run = (work: () => Promise<CompositionDetail>) => Promise<CompositionDetail | null>;
const db = (v: number) => (v <= 0 ? -60 : Math.round(20 * Math.log10(v) * 10) / 10);
const gain = (d: number) => (d <= -60 ? 0 : Math.round(10 ** (d / 20) * 1e4) / 1e4);

export function AudioClipInspector({ detail, clip, time, busy, edit, run, onRemove }: { detail: CompositionDetail; clip: AudioClip; time: number; busy: boolean; edit: EditByHand; run: Run; onRemove: () => void }) {
  const track = detail.audio.tracks.find((t) => t.n === clip.track);
  const file = detail.audio.files.find((f) => f.file === clip.file);
  const set = (to: { volume?: number; fadeIn?: number; fadeOut?: number }) => void run(() => api.editAudioClip(detail.name, clip.id, to));
  const move = (to: { start?: number; track?: number }) => void edit({ do: "moveSound", id: clip.id, start: clip.start, ...to });
  const trim = (to: { duration?: number; mediaStart?: number }) => void edit({ do: "trimSound", id: clip.id, ...to });
  const Icon = track?.voice ? Mic : AudioLines;
  return (
    <div className="pb-6">
      <Panel
        title={
          <>
            <Icon className="size-3.5" style={{ color: track?.voice ? VOICE : MUSIC }} /> {clip.file}
          </>
        }
        action={
          <Button size="xs" variant="ghost" className="hover:text-destructive" disabled={busy} onClick={onRemove} title="Take it off the timeline (⌫)">
            <Trash2 className="size-3" /> Remove
          </Button>
        }
      >
        <p className="text-muted-foreground">
          On {track?.label ?? `A${clip.track}`}, from {clip.start.toFixed(2)}s for {clip.duration.toFixed(2)}s, playing its file from {clip.mediaStart.toFixed(2)}s{file?.seconds ? ` of ${file.seconds.toFixed(2)}s` : ""}{clip.rate ? ` at ${clip.rate}×` : ""}.{clip.ducked ? " Ducked under the voice: HyperFrames' carve dips it where the voice speaks." : ""}
        </p>
        <div className="grid grid-cols-2 gap-2">
          <NumberBox label="Starts" unit="s" value={clip.start} step={0.04} min={0} onCommit={(v) => move({ start: v })} />
          <NumberBox label="Lasts" unit="s" value={clip.duration} step={0.04} min={0.04} onCommit={(v) => trim({ duration: v })} />
          <NumberBox label="From its file at" unit="s" value={clip.mediaStart} step={0.04} min={0} onCommit={(v) => trim({ mediaStart: v })} />
          <NumberBox label="Track" value={clip.track} step={1} min={1} max={99} onCommit={(v) => move({ track: Math.round(v) })} />
        </div>
        <div className="space-y-1">
          <NumberBox label={`Gain, ${dbText(clip.volume)}`} unit="dB" value={db(clip.volume)} step={0.5} min={-60} max={12} onCommit={(v) => set({ volume: gain(v) })} />
          <Button size="xs" variant="ghost" className="text-muted-foreground" disabled={clip.volume === 1} onClick={() => set({ volume: 1 })}>
            Back to 0 dB
          </Button>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <NumberBox label="Fade in" unit="s" value={clip.fadeIn} step={0.05} min={0} max={clip.duration} onCommit={(v) => set({ fadeIn: v })} />
          <NumberBox label="Fade out" unit="s" value={clip.fadeOut} step={0.05} min={0} max={clip.duration} onCommit={(v) => set({ fadeOut: v })} />
        </div>
        <Button size="xs" variant="outline" disabled={busy || time < clip.start || time > clip.start + clip.duration} onClick={() => trim({ duration: Math.max(0.04, Math.round((time - clip.start) * 1000) / 1000) })} title="End it at the playhead">
          End at playhead
        </Button>
      </Panel>
      {file && (track?.voice || file.transcript.state !== "none") && <WordsPanel detail={detail} file={file} busy={busy} run={run} />}
    </div>
  );
}

export function AudioTrackInspector({ detail, track, run }: { detail: CompositionDetail; track: AudioTrack; run: Run }) {
  const set = (edit: Parameters<typeof api.editAudioTrack>[2]) => void run(() => api.editAudioTrack(detail.name, track.n, edit));
  const [label, setLabel] = useState(track.label);
  useEffect(() => setLabel(track.label), [track.label]);
  const clips = detail.audio.clips.filter((c) => c.track === track.n);
  return (
    <div className="pb-6">
      <Panel
        title={
          <>
            {track.voice ? <Mic className="size-3.5" style={{ color: VOICE }} /> : <AudioLines className="size-3.5" style={{ color: MUSIC }} />} Track A{track.n}
          </>
        }
      >
        <p className="text-muted-foreground">
          {clips.length} {clips.length === 1 ? "clip" : "clips"}. A HyperFrames audio bus: its fader sets every clip on it, and muting it drops it from the mix, in the preview and the render.
          {track.hidden && !track.muted ? " Out of the mix now: another track is soloed." : ""}
        </p>
        <label className="block space-y-1">
          <span className="legend">Name</span>
          <Input value={label} onChange={(e) => setLabel(e.target.value)} onBlur={() => label.trim() && label !== track.label && set({ label })} onKeyDown={(e) => e.key === "Enter" && (e.currentTarget as HTMLInputElement).blur()} className="h-7 text-[12px]" />
        </label>
        <NumberBox label={`Fader, ${dbText(track.volume)}`} unit="dB" value={db(track.volume)} step={0.5} min={-60} max={12} onCommit={(v) => set({ volume: gain(v) })} />
        <div className="space-y-2">
          <Flag label="Mute" checked={track.muted} onChange={(muted) => set({ muted })} />
          <Flag label="Solo" checked={track.solo} onChange={(solo) => set({ solo })} />
          <Flag label="Voice track" hint="What music ducks under; its words come from its transcript" checked={track.voice} onChange={(voice) => set({ voice })} />
          {!track.voice && <Flag label="Duck under voice" hint="HyperFrames' voiceover carve on each clip, against the voice tracks, written again as they change" checked={track.duck} onChange={(duck) => set({ duck })} />}
        </div>
      </Panel>
    </div>
  );
}

/** A voice clip's words (HomeStudio#105): where its file's transcript stands, and transcribing it (again). */
function WordsPanel({ detail, file, busy, run }: { detail: CompositionDetail; file: AudioFile; busy: boolean; run: Run }) {
  const simpleShow = useSimpleShow();
  const t = file.transcript;
  const words = useQuery({ queryKey: ["transcript", detail.name, file.file], queryFn: () => api.transcript(detail.name, file.file), enabled: t.state === "done", staleTime: Infinity });
  const going = t.state === "queued" || t.state === "running";
  return (
    <Panel
      title={
        <>
          <Captions className="size-3.5" style={{ color: VOICE }} /> Words
        </>
      }
      action={
        <Button size="xs" variant="ghost" disabled={busy || going} onClick={() => void run(() => api.transcribe(detail.name, file.file))} title={simpleShow ? "Transcribe this audio" : "Transcribe its file with Parakeet, through HyperFrames"}>
          {t.state === "none" ? "Transcribe" : "Transcribe again"}
        </Button>
      }
    >
      <p className="text-muted-foreground">
        {t.state === "none" && "Not transcribed yet. A file on a voice track is transcribed by itself."}
        {t.state === "queued" && "Waiting for another file to finish transcribing."}
        {t.state === "running" && (simpleShow ? "Transcribing…" : "Transcribing with Parakeet…")}
        {t.state === "failed" && <span className="text-destructive">Couldn't transcribe: {t.error}</span>}
        {t.state === "done" && words.data && `${words.data.words.length} words and ${words.data.silences.length} pauses in ${file.file}, from ${words.data.model}${edited(words.data.words)}. Edit them in the transcript beside the timeline, or on the band under the waveform; Transcribe again keeps your edits.`}
      </p>
      {words.data?.lost?.length ? (
        <div className="space-y-1.5 rounded-md border border-amber-300/40 bg-amber-300/10 p-2 text-[12px]">
          <p>
            Transcribed again, {words.data.lost.length === 1 ? "one of your word edits wasn't" : `${words.data.lost.length} of your word edits weren't`} found on the new words:{" "}
            {words.data.lost.map((l) => `“${l.text}” at ${l.start.toFixed(2)} s (${l.edit.text !== undefined ? `corrected to “${l.edit.text}”` : "retimed"})`).join(", ")}.
          </p>
          <Button size="xs" variant="outline" disabled={busy} onClick={() => void run(() => api.forgetLostWords(detail.name, file.file))}>
            Let them go
          </Button>
        </div>
      ) : null}
    </Panel>
  );
}

/** How many of the words the owner corrected or retimed, as a clause. */
function edited(words: { heard?: string; retimed?: boolean }[]): string {
  const corrected = words.filter((w) => w.heard !== undefined).length;
  const retimed = words.filter((w) => w.retimed).length;
  const parts = [corrected ? `${corrected} corrected` : null, retimed ? `${retimed} retimed` : null].filter(Boolean);
  return parts.length ? ` (${parts.join(", ")})` : "";
}

function Flag({ label, hint, checked, onChange }: { label: string; hint?: string; checked: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className="flex items-center justify-between gap-2" title={hint}>
      <span>
        <span className="legend">{label}</span>
        {hint && <span className="block text-[12px] text-muted-foreground/80">{hint}</span>}
      </span>
      <Switch size="sm" checked={checked} onCheckedChange={onChange} aria-label={label} />
    </label>
  );
}
