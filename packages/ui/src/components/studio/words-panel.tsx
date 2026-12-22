import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Type } from "lucide-react";
import type { CompositionShot } from "@homestudio/contract/api";
import { keepStyling } from "@homestudio/contract/styled";
import { api } from "@/lib/api";
import { Panel } from "./shell";
import { sceneOf } from "@homestudio/contract/scenes";
import { languageName, slotOfSrc, Words } from "./languages-panel";
import { useStudio } from "./studio-context";

/** The note a styled line's field shows when the edit would replace its markup (408); the same rule the engine applies. */
export const styleNote = (line: { markup?: string; text: Record<string, string> }, draft: string, own: string) => {
  const words = draft.trim();
  return line.markup && words && words !== line.text[own] && keepStyling(line.markup, words) === null ? "Rewriting these words drops their colour and style." : undefined;
};

/**
 * An authored scene's Words (the title card, the end card): one field per text line of the scene, labelled by its role,
 * with the language picked on the picture beside the composition's own. Each save is `setLine`, one Undo.
 * An edit in the composition's own language keeps the markup inside the line (a styled span) when it changes one stretch of words, else
 * the markup is replaced by the plain words (a line break stays one) and the field says so; other languages keep the element as it is.
 */
export function WordsPanel({ scene, language, onEdited }: { scene: CompositionShot; language: string; onEdited: () => void }) {
  const { name, detail, run, seek, fps } = useStudio();
  const queryClient = useQueryClient();
  const languages = detail.languages ?? [detail.language];
  const own = languages[0]!;
  const picked = languages.slice(1).includes(language) ? language : null;
  const data = useQuery({ queryKey: ["lines", name, languages.join(","), detail.history?.head ?? null, detail.player?.version ?? null], queryFn: () => api.lines(name) });
  const lines = (data.data?.lines ?? []).filter((l) => l.kind !== "voice" && slotOfSrc(l.src) === scene.slot);
  if (lines.length === 0) return null;
  const locked = !!detail.source;
  const save = (src: string, id: string, tag: string, text: string) =>
    void run(() => api.setLine(name, { src, id, language: tag, text })).then((d) => {
      if (!d) return;
      void queryClient.invalidateQueries({ queryKey: ["lines", name] });
      onEdited();
    });
  const jump = () => seek(Math.round(scene.start * fps));
  return (
    <Panel title={<><Type className="size-3.5" /> Words</>} fold={{ summary: `${lines.length} ${lines.length === 1 ? "line" : "lines"}`, defaultOpen: true }}>
      <div className="space-y-2 text-xs" role="list" aria-label="Words">
        {picked && (
          <div className="grid grid-cols-2 gap-2 text-[11px] text-muted-foreground">
            <span>{languageName(own)}</span>
            <span>{languageName(picked)}</span>
          </div>
        )}
        {lines.map((line) => (
          <div key={`${line.src}#${line.id}`} role="listitem" className="space-y-1">
            <span className="text-[10.5px] text-muted-foreground">{line.label}</span>
            <div className={picked ? "grid grid-cols-2 gap-2" : undefined}>
              <Words label={`${line.label} in ${languageName(own)}`} value={line.text[own] ?? ""} flagged={false} readOnly={locked} warn={(d) => styleNote(line, d, own)} onSave={(t) => t.trim() && save(line.src, line.id, own, t)} onFocus={jump} />
              {picked && <Words label={`${line.label} in ${languageName(picked)}`} value={line.text[picked] ?? ""} flagged={line.missing.includes(picked) || !line.text[picked]} fallback={line.text[own]} readOnly={locked} onSave={(t) => save(line.src, line.id, picked, t)} onFocus={jump} />}
            </div>
          </div>
        ))}
      </div>
    </Panel>
  );
}

/**
 * A picked caption cue's words in each language (409): the composition's own beside every other, side by side like the Words panel,
 * each saved by `setLine`, one Undo. Nothing for a composition of one language or a cue that has no line.
 */
export function CueTranslations({ slot, id, onEdited }: { slot: string; id: string; onEdited: () => void }) {
  const { name, detail, run, seek, fps } = useStudio();
  const queryClient = useQueryClient();
  const languages = detail.languages ?? [detail.language];
  const own = languages[0]!;
  const data = useQuery({ queryKey: ["lines", name, languages.join(","), detail.history?.head ?? null, detail.player?.version ?? null], queryFn: () => api.lines(name), enabled: languages.length > 1 });
  const line = data.data?.lines.find((l) => l.kind === "caption" && slotOfSrc(l.src) === slot && (l.element === id || l.id === `#${id}`));
  if (languages.length < 2 || !line) return null;
  const save = (tag: string, text: string) =>
    void run(() => api.setLine(name, { src: line.src, id: line.id, language: tag, text })).then((d) => {
      if (!d) return;
      void queryClient.invalidateQueries({ queryKey: ["lines", name] });
      onEdited();
    });
  const scene = sceneOf(detail.shotsInOrder, slot);
  const jump = () => scene && seek(Math.round(scene.start * fps));
  const locked = !!detail.source;
  return (
    <Panel title={<><Type className="size-3.5" /> In each language</>} fold={{ summary: languages.map(languageName).join(" · "), defaultOpen: true }}>
      <div className="grid grid-cols-2 gap-2 text-xs">
        {languages.map((tag) => (
          <div key={tag} className="space-y-0.5">
            <span className="text-[11px] text-muted-foreground">{languageName(tag)}</span>
            <Words label={`Caption in ${languageName(tag)}`} value={line.text[tag] ?? ""} flagged={tag !== own && (line.missing.includes(tag) || !line.text[tag])} fallback={line.text[own]} readOnly={locked} warn={tag === own ? (d) => styleNote(line, d, own) : undefined} onSave={(t) => (tag !== own || t.trim()) && save(tag, t)} onFocus={jump} />
          </div>
        ))}
      </div>
    </Panel>
  );
}
