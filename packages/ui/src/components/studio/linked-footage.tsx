import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Film, Loader2, Plus } from "lucide-react";
import type { CompositionDetail, CompositionShot, FilmJob, Footage, LinkedFootage } from "@homestudio/contract/api";
import { Button } from "@/components/ui/button";
import { api, explain, retryReach } from "@/lib/api";
import { describeJob, recordJob } from "@/lib/films";
import { cn } from "@/lib/utils";
import type { Run } from "./composition-helpers";
import { useSceneCase } from "./scene-case";
import { CaseSettings } from "./scene-recipe";
import { Fold } from "./inspector-filter";
import { SwapStrip } from "./swap-strip";

/**
 * The footage an authored scene plays that names its case (`data-case`): each case's settings in its
 * recipe's own controls, kept in this browser until Film again writes them into the case and films it. The film lands as the src of every element naming the case, one change.
 */
export function LinkedFootageList({ detail, scene, run, sceneSecond }: { detail: CompositionDetail; scene: CompositionShot; run: Run; sceneSecond: number }) {
  if (!scene.footage?.length) return null;
  // Each opens while the filter holds words, its settings narrowed to them.
  const links = scene.footage;
  const now = links.filter((link) => onScreen(scene, link, sceneSecond) === true);
  const elsewhere = links.filter((link) => !now.includes(link));
  return (
    <div className="space-y-1.5 border-t pt-3">
      {now.map((link) => (
        <LinkedFootageCase key={link.ref} detail={detail} scene={scene} link={link} run={run} sceneSecond={sceneSecond} now />
      ))}
      {elsewhere.length > 0 &&
        (now.length === 0 ? (
          elsewhere.map((link) => <LinkedFootageCase key={link.ref} detail={detail} scene={scene} link={link} run={run} sceneSecond={sceneSecond} />)
        ) : (
          <Fold inner title="Elsewhere in this scene" summary={`${elsewhere.length}`}>
            {elsewhere.map((link) => (
              <LinkedFootageCase key={link.ref} detail={detail} scene={scene} link={link} run={run} sceneSecond={sceneSecond} />
            ))}
          </Fold>
        ))}
    </div>
  );
}

/**
 * Whether footage is on screen at second `t` of its scene: one of its elements is, by the scene's timed elements
 * (`sceneElements`, in scene seconds). Undefined when none of its elements is timed there.
 */
export function onScreen(scene: CompositionShot, link: LinkedFootage, t: number): boolean | undefined {
  const timed = link.elements.map((e) => scene.sceneElements?.find((s) => s.id === e.id)).filter((s) => !!s);
  if (timed.length === 0) return undefined;
  return timed.some((s) => s.start <= t && t < s.start + s.duration);
}

/** One linked footage, folded to its recipe, case and what it plays until opened. `now`: on screen at the playhead. */
export function LinkedFootageCase({ detail, scene, link, run, sceneSecond, now = false, defaultOpen = false }: { detail: CompositionDetail; scene: CompositionShot; link: LinkedFootage; run: Run; sceneSecond: number; now?: boolean; defaultOpen?: boolean }) {
  const queryClient = useQueryClient();
  const footage: Footage = { shot: `${scene.slot}#${link.ref}`, producer: link.producer, media: link.media, present: true, case: link.case, passes: [] };
  const state = useSceneCase(detail, scene, footage, run, { held: `footage:${link.ref}`, recipe: link.recipe });
  const [job, setJob] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const films = useQuery({ queryKey: ["films"], queryFn: api.films, retry: retryReach, staleTime: Infinity });
  const mine: FilmJob | undefined = films.data?.find((j) => j.id === job) ?? films.data?.find((j) => !j.dry && j.producer === link.producer && j.shot.startsWith(`${link.case.experiment}/${link.case.case}`) && ["queued", "filming"].includes(j.state));
  const filming = !!mine && ["queued", "filming"].includes(mine.state);
  const progress = mine?.state === "filming" && mine.progress?.frames ? Math.round((mine.progress.frames.done / Math.max(1, mine.progress.frames.total)) * 100) : null;
  // Where the playhead is in this footage's clip: a key added lands under it.
  const el = link.elements[0];
  const playhead = el ? Math.max(0, (sceneSecond - el.start) * (el.rate || 1) + el.mediaStart) : 0;

  const refilm = async () => {
    setSaid(null);
    try {
      const answer = await api.refilmFootage(detail.name, scene.slot, link.ref);
      if (answer.job) {
        setJob(answer.job.id);
        recordJob(queryClient, answer.job);
      }
    } catch (e) {
      setSaid(explain(e).detail);
    }
  };

  const words = link.elements.length === 1 ? `#${link.elements[0]!.id || link.elements[0]!.tag}` : `${link.elements.length} elements`;
  return (
    <Fold
      inner
      defaultOpen={defaultOpen}
      mark={now ? "var(--ok)" : undefined}
      title={
        <>
          <span className="font-display text-[13px] leading-none">{link.recipe ?? "no case saved"}</span>
          {now && <span className="tc text-[9.5px] text-ok">now</span>}
        </>
      }
      summary={
        <span title={`${link.ref}, played by ${link.elements.map((e) => e.id || e.tag).join(", ")}`}>
          {filming ? (progress !== null ? `filming ${progress}%` : "filming") : `${link.case.case} · ${words}`}
        </span>
      }
    >
      <p className="tc truncate text-[10px] text-muted-foreground">
        {link.case.experiment} / {link.case.case} · {words}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <span className={cn("flex min-w-0 items-center gap-1.5 text-[11px]", filming ? "text-foreground" : "text-muted-foreground")}>
          <span className={cn("size-1.5 shrink-0 rounded-full", filming ? "animate-pulse motion-reduce:animate-none bg-primary" : mine?.state === "failed" ? "bg-destructive" : "bg-ok")} />
          <span className="truncate">{filming ? (progress !== null ? `filming ${progress}%` : describeJob(mine!).label) : mine?.state === "failed" ? describeJob(mine).label : link.playing ? `plays ${link.playing}` : "plays a copy"}</span>
        </span>
        <Button size="xs" variant="outline" className="ml-auto" disabled={filming || !link.values} onClick={() => void refilm()} title={`Film case ${link.case.case} again`}>
          {filming ? <Loader2 className="size-3 animate-spin motion-reduce:animate-none" /> : <Film className="size-3" />} Refilm
        </Button>
      </div>
      {filming && mine && describeJob(mine).detail && <p className="text-[10.5px] text-muted-foreground">{describeJob(mine).detail}</p>}
      {!filming && link.newest && link.newest !== link.playing && (
        <div className="flex items-center gap-2 rounded-lg border border-primary/40 bg-primary/[0.06] px-2.5 py-1.5">
          <span className="min-w-0 flex-1 truncate text-[11px]" title={`A newer film of case ${link.case.case} than the one it plays`}>
            Newer film: {link.newest}
          </span>
          <Button size="xs" variant="outline" onClick={() => void run(() => api.useFootageFilm(detail.name, scene.slot, link.ref, link.newest!))} title="Play it here, in every element naming this case">
            Use it
          </Button>
        </div>
      )}
      {!filming && <ElementChoices detail={detail} scene={scene} link={link} run={run} />}
      {said && <p className="text-[11px] text-destructive">{said}</p>}
      {!link.values ? (
        <p className="text-[11px] text-muted-foreground">
          {link.producer} has no saved case {link.case.experiment}/{link.case.case}: save it as a case of its recipe to edit and film it from here.
        </p>
      ) : state.state === "ready" ? (
        <CaseSettings
          c={state.scene}
          filming={filming}
          playhead={playhead}
          inside
          refilm={async () => {
            await refilm();
            void queryClient.invalidateQueries({ queryKey: ["composition", detail.name] });
          }}
        />
      ) : state.state === "loading" ? (
        <p className="text-[11px] text-muted-foreground">Reading its case…</p>
      ) : (
        <p className="text-[11px] text-muted-foreground">{state.why}</p>
      )}
    </Fold>
  );
}

/** The producer's shot a reference names (`refs/shots/<producer>/<experiment>/<folder>/clip.mp4` → `<experiment>/<folder>`), or undefined. */
function shotOfSrc(src: string, producer: string): string | undefined {
  const parts = src.split("/");
  if (parts[0] !== "refs" || parts[1] !== "shots" || parts[2] !== producer || parts.length < 5) return undefined;
  try {
    return parts.slice(3, -1).map(decodeURIComponent).join("/");
  } catch {
    return undefined;
  }
}

/**
 * Each element of a linked footage and the cases it can play, element by element: the ones it has played (the one
 * it was made with first, the one playing ticked) and the other cases of its experiment, each a click away. Only
 * that element changes, and what it played stays a choice to go back to. One change Undo takes back.
 */
function ElementChoices({ detail, scene, link, run }: { detail: CompositionDetail; scene: CompositionShot; link: LinkedFootage; run: Run }) {
  const saved = useQuery({ queryKey: ["experiments", link.producer, link.recipe], queryFn: () => api.experiments(link.producer, link.recipe!), enabled: !!link.recipe, retry: retryReach, staleTime: 5 * 60_000 });
  const experiment = saved.data?.find((e) => e.name === link.case.experiment)?.experiment;
  const cases = experiment && "cases" in experiment ? (experiment.cases ?? []).map((c) => c.name) : [];
  const caseName = (ref: string) => ref.split("/").pop() ?? ref;
  const choose = (element: string, ref: string, src?: string) => {
    const shot = src ? shotOfSrc(src, link.producer) : undefined;
    void run(() => api.chooseLinked(detail.name, scene.slot, { element, ref, ...(shot ? { shot } : {}) }));
  };
  const [swapping, setSwapping] = useState<string | null>(null);
  const pills = cases.length > 1 || link.elements.some((x) => x.alternatives?.length);
  if (!pills && !link.elements.some((e) => e.id)) return null;
  return (
    <div className="space-y-1">
      {link.elements.map((e) => {
        const held = e.alternatives ?? [{ ref: link.ref, src: e.src }];
        const others = cases.map((c) => `${link.producer}:${link.case.experiment}/${c}`).filter((ref) => !held.some((a) => a.ref === ref));
        return (
          <div key={e.id || e.src} className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-1 text-[11px]">
              <span className="tc mr-0.5 text-[10px] text-muted-foreground">#{e.id || e.tag} plays</span>
              {pills && held.map((a, i) => {
                const on = a.ref === link.ref && a.src === e.src;
                return (
                  <Button key={`${a.ref} ${a.src}`} size="xs" variant={on ? "secondary" : "outline"} className="h-5 px-1.5 text-[10px]" disabled={on || !e.id} onClick={() => choose(e.id, a.ref, a.src)} title={`${a.ref}, ${shotOfSrc(a.src, link.producer) ?? a.src}${i === 0 ? ", the case it was made with" : ""}`}>
                    {on && <Check className="size-2.5" />}
                    {caseName(a.ref)}
                    {held.length > 1 && i === 0 && <span className="text-muted-foreground"> · made with</span>}
                  </Button>
                );
              })}
              {pills && others.map((ref) => (
                <Button key={ref} size="xs" variant="ghost" className="h-5 px-1.5 text-[10px]" disabled={!e.id} onClick={() => choose(e.id, ref)} title={`Play case ${caseName(ref)}'s newest film`}>
                  <Plus className="size-2.5" />
                  {caseName(ref)}
                </Button>
              ))}
              {e.id && (
                <Button size="xs" variant={swapping === e.id ? "secondary" : "ghost"} className="ml-auto h-5 px-1.5 text-[10px]" onClick={() => setSwapping(swapping === e.id ? null : e.id)} title={`Swap #${e.id} to another shot`}>
                  Swap…
                </Button>
              )}
            </div>
            {swapping === e.id && <SwapStrip detail={detail} scene={scene} element={e.id} run={run} />}
          </div>
        );
      })}
    </div>
  );
}
