import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, X } from "lucide-react";
import type { CompositionLine } from "@homestudio/contract/api";
import { sceneOf } from "@homestudio/contract/scenes";
import { Select, SelectContent, SelectItem, SelectTrigger } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { api } from "@/lib/api";
import { LANGUAGES } from "@/lib/format";
import { languageName } from "@/lib/language-name";
import { cn } from "@/lib/utils";
import { Switch } from "@/components/parts";
import { useStudio } from "./studio-context";

/** The languages offered to add, by BCP 47 tag. */
export const OFFERED = LANGUAGES.filter((t) => t !== "en");

export { languageName };

/** The slot of the scene a line sits in: its `src` is `compositions/<slot>.html`; none for the root page's own lines. */
export function slotOfSrc(src: string): string | null {
  const m = /^compositions\/(.+)\.html$/.exec(src);
  return m ? m[1]! : null;
}

/** Words saved when the field is left, only when they changed; read only for what the voice says. */
export function Words({ value, label, flagged, fallback, readOnly, warn, onSave, onFocus }: { value: string; label: string; flagged: boolean; /** Its own language's words, shown faded where this language has none. */ fallback?: string; readOnly?: boolean; warn?: (draft: string) => string | undefined; onSave: (text: string) => void; onFocus: () => void }) {
  const [draft, setDraft] = useState(value);
  const [was, setWas] = useState(value);
  if (value !== was) {
    setWas(value);
    setDraft(value);
  }
  const note = warn?.(draft);
  return (
    <div className="space-y-0.5">
    <Textarea
      value={draft}
      rows={2}
      aria-label={label}
      readOnly={readOnly}
      title={readOnly ? "What the voice says: change it in the captions" : undefined}
      placeholder={flagged ? fallback : undefined}
      onFocus={onFocus}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => draft !== value && onSave(draft)}
      className={cn("min-h-9 resize-none px-1.5 py-1 text-xs md:text-xs", flagged && "border-amber-300/60 bg-amber-300/[0.06]", readOnly && "text-muted-foreground")}
    />
    {note && <p className="text-[12px] text-amber-600 dark:text-amber-300">{note}</p>}
    </div>
  );
}

/**
 * The Languages tab: the composition's languages, one to add, and every line in its own language beside the one picked,
 * typed in place. A line left empty plays its own language's words. A row's label jumps the playhead to its scene, a caption
 * group's (a voice line, 404) to where it comes on; a group's own words are the voice's, edited in the captions.
 */
export function LanguagesPanel({ language, setLanguage, onEdited }: { language: string; setLanguage: (tag: string) => void; onEdited: () => void }) {
  const { name, detail, run, seek, fps } = useStudio();
  const queryClient = useQueryClient();
  const locked = !!detail.source;
  const languages = detail.languages ?? [detail.language];
  const own = languages[0]!;
  const others = languages.slice(1);
  const picked = others.includes(language) ? language : others[0];
  const lines = useQuery({ queryKey: ["lines", name, languages.join(","), detail.history?.head ?? null, detail.player?.version ?? null], queryFn: () => api.lines(name), enabled: others.length > 0 });
  const changed = () => {
    void queryClient.invalidateQueries({ queryKey: ["lines", name] });
    onEdited();
  };
  const save = (line: CompositionLine, tag: string, text: string) => void run(() => api.setLine(name, { src: line.src, id: line.id, language: tag, text })).then((d) => d && changed());
  const jump = (line: CompositionLine) => {
    if (line.at !== undefined) return seek(Math.round(line.at * fps));
    const slot = slotOfSrc(line.src);
    const scene = slot ? sceneOf(detail.shotsInOrder, slot) : undefined;
    if (scene) seek(Math.round(scene.start * fps));
  };
  const addable = OFFERED.filter((t) => !languages.includes(t));
  return (
    <div className="space-y-3 p-2.5 text-xs">
      <div className="flex flex-wrap items-center gap-1.5">
        {languages.map((t, i) => (
          <span key={t} className="inline-flex items-center gap-1 rounded-md border bg-card/60 px-1.5 py-0.5">
            {languageName(t)}
            {i > 0 && !locked && (
              <button type="button" aria-label={`Remove ${languageName(t)}`} className="text-muted-foreground hover:text-destructive" onClick={() => void run(() => api.removeLanguage(name, t)).then((d) => d && changed())}>
                <X className="size-3" />
              </button>
            )}
          </span>
        ))}
        {!locked && addable.length > 0 && (
          <Select value="" onValueChange={(t) => void run(() => api.addLanguage(name, t)).then((d) => d && (setLanguage(t), changed()))}>
            <SelectTrigger size="sm" className="h-7 w-auto gap-1 px-2 text-[12px]" aria-label="Add language">
              <span className="flex items-center gap-1">
                <Plus className="size-3" /> Add language
              </span>
            </SelectTrigger>
            <SelectContent position="popper">
              {addable.map((t) => (
                <SelectItem key={t} value={t} className="text-xs">
                  {languageName(t)} · {t}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      </div>
      {picked && (
        <>
          {others.length > 1 && <Switch aria-label="Language shown" value={picked} onChange={setLanguage} items={others.map((t) => ({ id: t, label: languageName(t) }))} />}
          {lines.data?.missing[picked] ? <p className="text-amber-200">{lines.data.missing[picked]} missing in {languageName(picked)}</p> : null}
          {(lines.data?.lines ?? []).some((l) => l.stale?.includes(picked)) ? <p className="text-amber-200">Some words changed since they were translated: check the marked lines</p> : null}
          <div className="space-y-2" role="list" aria-label="Lines">
            <div className="grid grid-cols-2 gap-2 text-[12px] text-muted-foreground">
              <span>{languageName(own)}</span>
              <span>{languageName(picked)}</span>
            </div>
            {(lines.data?.lines ?? []).map((line) => {
              const empty = line.missing.includes(picked) || !line.text[picked] || !!line.stale?.includes(picked);
              return (
                <div key={`${line.src}#${line.id}`} role="listitem" className="space-y-1">
                  <button type="button" className="text-[12px] text-muted-foreground hover:text-foreground" onClick={() => jump(line)}>
                    {line.label}
                  </button>
                  <div className="grid grid-cols-2 gap-2">
                    <Words label={`${line.label} in ${languageName(own)}`} value={line.text[own] ?? ""} flagged={false} readOnly={line.kind === "voice"} onSave={(t) => t.trim() && save(line, own, t)} onFocus={() => jump(line)} />
                    <Words label={`${line.label} in ${languageName(picked)}`} value={line.text[picked] ?? ""} flagged={empty} fallback={line.text[own]} onSave={(t) => save(line, picked, t)} onFocus={() => jump(line)} />
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
