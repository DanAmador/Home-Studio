import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import type { CompositionDetail, SourceCuts } from "@homestudio/contract/api";
import { isSpeakers, labelColor, labelName, speakerLookup } from "@/components/studio/bands";
import { api, retryReach } from "@/lib/api";
import { referenceOf, sourceWords, type SourceWord } from "./board";
import type { CutWord } from "./cut-words";

/** What the review page reads of a clip's source: the composition, what is said in it and by whom, in the source's seconds. */
export interface SourceRead {
  detail: CompositionDetail | undefined;
  /** Null while they load, or when nothing was heard. */
  words: SourceWord[] | null;
  cutWords: CutWord[] | null;
  speakerMeta?: ReadonlyMap<string, { name: string; color: string }>;
  /** The composition's own transcript, whose words can be corrected; none for a recording. */
  file: string | null;
}

/** Reads one source; `board` null reads nothing. Every query is the studio's own, so what is read once is there for both. */
export function useSourceRead(board: Pick<SourceCuts, "source" | "kind" | "seconds"> | null): SourceRead {
  const source = board?.source ?? "";
  const kind = board?.kind;
  const seconds = board?.seconds ?? 0;
  const detail = useQuery({ queryKey: ["composition", source], queryFn: () => api.composition(source), enabled: kind === "composition", retry: retryReach });
  const ref = useMemo(
    () => (kind === "recording" ? referenceOf({ kind, recording: source }) : kind === "composition" && detail.data ? referenceOf({ kind, detail: detail.data }) : null),
    [kind, source, detail.data],
  );
  const tracks = useQuery({ queryKey: ["tracks", ref?.recording], queryFn: () => api.recordingTracks(ref!.recording), enabled: !!ref, retry: retryReach, staleTime: 30_000 });
  const wordsTrack = tracks.data?.tracks.find((t) => t.kind === "words");
  const speakersTrack = tracks.data?.tracks.find(isSpeakers);
  const heard = useQuery({
    queryKey: ["track", ref?.recording, wordsTrack?.id],
    queryFn: () => api.recordingTrack(ref!.recording, wordsTrack!.id),
    enabled: !!ref && !!wordsTrack,
    retry: retryReach,
    staleTime: 60_000,
  });
  const speakers = useQuery({
    queryKey: ["track-body", ref?.recording, speakersTrack?.id, tracks.data?.read[speakersTrack?.id ?? ""] ?? "", tracks.data?.read.edits ?? ""],
    queryFn: () => api.recordingTrack(ref!.recording, speakersTrack!.id),
    enabled: !!ref && !!speakersTrack && speakersTrack.labels.filter((l) => l !== "room").length >= 2,
    retry: retryReach,
    staleTime: Infinity,
  });
  // A composition's words are its own (its voice file's transcript, as corrected in the studio or here); a recording's, its prep's.
  const own = useQuery({ queryKey: ["transcript", source, ref?.file], queryFn: () => api.transcript(source, ref!.file!), enabled: kind === "composition" && !!ref?.file, retry: retryReach, staleTime: 5_000 });
  const ownFile = kind === "composition" && ref?.file && !own.isError ? ref.file : null;
  const words = useMemo<SourceWord[] | null>(() => {
    if (ownFile && ref) return own.data ? sourceWords(own.data.words, ref, seconds || Infinity) : null;
    if (!ref || !wordsTrack) return null;
    const transcript = heard.data?.kind === "words" ? heard.data.transcript : null;
    return transcript ? sourceWords(transcript.words, ref, seconds || Infinity) : [];
  }, [ref, wordsTrack, heard.data, seconds, ownFile, own.data]);
  const said = useMemo<Pick<SourceRead, "cutWords" | "speakerMeta">>(() => {
    if (!words) return { cutWords: null };
    const file = ownFile ?? ref?.recording ?? "";
    const inRecording = (t: number) => (t + (ref?.shift ?? 0)) * (ref?.rate ?? 1);
    const body = speakers.data?.kind === "segments" ? speakers.data : null;
    const look = body && speakersTrack ? speakerLookup(body.segments) : null;
    const meta = new Map<string, { name: string; color: string }>();
    const cutWords = words.map((w): CutWord => {
      const who = look?.(inRecording(w.start), inRecording(w.end));
      if (who && speakersTrack && !meta.has(who)) meta.set(who, { name: labelName(speakersTrack, who), color: labelColor(speakersTrack.labels, who) });
      return { pin: w.id, file, text: w.text, start: w.start, end: w.end, ...(w.heard !== undefined ? { heard: w.heard } : {}), ...(who !== undefined ? { who } : {}) };
    });
    return { cutWords, ...(meta.size > 0 ? { speakerMeta: meta } : {}) };
  }, [words, ownFile, ref, speakers.data, speakersTrack]);
  return { detail: detail.data, words, ...said, file: own.data ? ownFile : null };
}
