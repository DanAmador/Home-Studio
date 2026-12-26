import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Crop, Minus, Plus, ZoomIn } from "lucide-react";
import type { CompositionFormat, FramingEdit, FramingElement, FramingScene } from "@homestudio/contract/api";
import { Button } from "@/components/ui/button";
import { api, explain } from "@/lib/api";
import { cn } from "@/lib/utils";
import { frameOnChoice, outsideTitleSafe, panRect, parseRect, type Rect, rectTarget, wholeFilm, wordsShowing, zoomRect } from "./framing";
import { Fold } from "../studio/inspector-filter";
import { useSimpleShow } from "../studio/studio-context";

/**
 * A format's framing of the scene at the playhead (ADR 0003): each shot's window onto its film and each
 * zoom, as the format on the monitor plays it. A format other than the composition's own can have its
 * own target and room; the composition's own shape plays the scenes as they are.
 */

export function useFraming(name: string) {
  return useQuery({ queryKey: ["framing", name], queryFn: () => api.framing(name) });
}

/** The scene the panel frames: the picked shot's, else the one at the playhead (the later of two that overlap). */
export function sceneAt(scenes: FramingScene[] | undefined, time: number, slot: string | null): FramingScene | undefined {
  if (!scenes) return undefined;
  if (slot) {
    const picked = scenes.find((s) => s.slot === slot);
    if (picked) return picked;
  }
  return [...scenes].reverse().find((s) => time >= s.start && time < s.start + s.seconds) ?? scenes[0];
}

/** Whether a scene has framing of its own in a format. */
export const framedIn = (scene: FramingScene, format: string): boolean => scene.elements.some((e) => e.formats[format]);

export function FramingPanel({ name, format, own, time, slot, label, onChanged, iframe }: { name: string; format: CompositionFormat; own: string; time: number; slot: string | null; label: (id: string) => string; onChanged: () => void; iframe?: HTMLIFrameElement | null }) {
  const queryClient = useQueryClient();
  const framing = useFraming(name);
  const [error, setError] = useState<string | null>(null);
  const edit = useMutation({
    mutationFn: (e: Omit<FramingEdit, "format">) => api.setFraming(name, { ...e, format: format.id }),
    onSuccess: (scenes) => {
      queryClient.setQueryData(["framing", name], scenes);
      setError(null);
      onChanged();
    },
    onError: (e) => setError(explain(e).detail),
  });
  const scene = sceneAt(framing.data, time, slot);
  const sceneSlot = scene?.slot;
  const isOwn = format.id === own;
  // The words showing at the playhead that leave title-safe, measured on the monitor's player in a format other than the composition's own.
  const [outside, setOutside] = useState<string[]>([]);
  useEffect(() => {
    if (isOwn || !iframe || !sceneSlot) {
      setOutside([]);
      return;
    }
    const id = setTimeout(() => {
      const shown = wordsShowing(iframe, sceneSlot);
      setOutside(shown ? [...new Set(outsideTitleSafe(shown.rects, shown.width, shown.height))] : []);
    }, 300);
    return () => clearTimeout(id);
  }, [isOwn, iframe, sceneSlot, time, format.id]);
  // The old player's words don't stand under a new format's label before its own are measured.
  useEffect(() => setOutside([]), [format.id, iframe]);
  // A scene with no picture to frame (a card of text alone) still shows the warning.
  const framed = !!scene && scene.elements.length > 0;
  if (!framing.data || !scene || (!framed && outside.length === 0)) return null;

  return (
    <Fold
      title={
        <>
          <Crop className="size-3.5" /> Framing
        </>
      }
      mark={outside.length > 0 ? "#f59e0b" : undefined}
      summary={
        <>
          {scene.slot} · {label(format.id)}
          {outside.length > 0 && <span className="text-amber-500"> · text outside title-safe</span>}
        </>
      }
    >
      {!framed ? null : isOwn ? (
        <p className="text-muted-foreground">
          {label(own)} is the composition's own shape: it plays the scenes as they're written. Pick another format on the monitor to frame {scene.slot} for it.
        </p>
      ) : (
        <p className="text-muted-foreground">How {label(format.id)} frames {scene.slot}. A value of its own here never changes {label(own)}.</p>
      )}
      {error && <p className="text-destructive">{error}</p>}
      {outside.length > 0 && (
        <p className="text-[12px] text-amber-500" title={outside.join(", ")}>
          Outside title-safe here: {outside.slice(0, 5).join(", ")}
          {outside.length > 5 ? "…" : ""}
        </p>
      )}
      <ul className="space-y-2">
        {scene.elements.map((el) =>
          el.kind === "footage" ? (
            <FootageFraming key={`${scene.slot}:${format.id}:${el.index}`} el={el} name={name} slot={scene.slot} format={format.id} formatLabel={label(format.id)} readOnly={isOwn} busy={edit.isPending} set={(values) => edit.mutate({ src: scene.src, index: el.index, ...values })} onChanged={onChanged} />
          ) : (
            <ElementFraming key={el.index} el={el} format={format.id} formatLabel={label(format.id)} readOnly={isOwn} busy={edit.isPending} set={(values) => edit.mutate({ src: scene.src, index: el.index, ...values })} />
          ),
        )}
      </ul>
    </Fold>
  );
}

const short = (target: string | null) => (target ? (target.length > 34 ? `${target.slice(0, 33)}…` : target) : "the whole picture");

/** Past this many regions (a UI shot records one per cell), they're a list to pick from, not buttons. */
const REGION_CHIPS = 6;

function ElementFraming({ el, format, formatLabel, readOnly, busy, set }: { el: FramingElement; format: string; formatLabel: string; readOnly: boolean; busy: boolean; set: (v: { target?: string | null; pad?: number | null }) => void }) {
  const mine = el.formats[format];
  const target = mine?.target ?? el.shared.target;
  const pad = mine?.pad ?? el.shared.pad ?? 0;
  const [room, setRoom] = useState(pad);
  const [typed, setTyped] = useState(target ?? "");
  useEffect(() => setRoom(pad), [pad]);
  useEffect(() => setTyped(target ?? ""), [target]);
  const rect = parseRect(target);
  const box = (next: [number, number, number, number]) => set({ target: rectTarget(next) });
  const regions = el.regions;

  return (
    <li className={cn("space-y-1.5 rounded-md border p-2", mine && "border-primary/50")}>
      <div className="flex items-center gap-1.5">
        {el.kind === "zoom" ? <ZoomIn className="size-3.5 text-muted-foreground" /> : <Crop className="size-3.5 text-muted-foreground" />}
        <span className="tc truncate font-medium">{el.label}</span>
        {mine ? <span className="tc ml-auto shrink-0 rounded bg-primary/20 px-1 text-[12px] text-primary">{formatLabel} own</span> : <span className="tc ml-auto shrink-0 text-[12px] text-muted-foreground">shared</span>}
      </div>
      <p className="tc text-[12px] text-muted-foreground" title={target ?? ""}>
        {short(target)} · room {pad}
        {mine && el.shared.target !== target ? ` (shared: ${short(el.shared.target)})` : ""}
      </p>
      {!readOnly && (
        <>
          <div className="flex flex-wrap gap-1">
            {mine && (
              <Button size="sm" variant="outline" className="h-6 px-2 text-[12px]" disabled={busy} onClick={() => set({ target: null, pad: null })} title="Give this format the shared framing back">
                Shared
              </Button>
            )}
            {el.film && (
              <Button size="sm" variant="outline" className={cn("h-6 px-2 text-[12px]", target === wholeFilm(el.film) && "border-primary")} disabled={busy} onClick={() => set({ target: wholeFilm(el.film!), pad: 0 })} title="The whole film, cropped to this format's shape">
                Whole picture
              </Button>
            )}
            {regions.length <= REGION_CHIPS ? (
              regions.map((r) => (
                <Button key={r} size="sm" variant="outline" className={cn("tc h-6 px-2 text-[12px]", target === r && "border-primary")} disabled={busy} onClick={() => set({ target: r })} title={`Follow ${r}, a region the shot's tracking data records`}>
                  {r}
                </Button>
              ))
            ) : (
              <select
                value={regions.includes(target ?? "") ? target! : ""}
                disabled={busy}
                onChange={(e) => e.target.value && set({ target: e.target.value })}
                className="tc h-6 rounded-md border bg-transparent px-1 text-[12px]"
                aria-label="Follow a region"
                title="A region the shot's tracking data records"
              >
                <option value="">Region… ({regions.length})</option>
                {regions.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
            )}
            {regions.length > 1 && regions.length <= REGION_CHIPS && (
              <Button size="sm" variant="outline" className={cn("tc h-6 px-2 text-[12px]", target === regions.join("+") && "border-primary")} disabled={busy} onClick={() => set({ target: regions.join("+") })} title="Keep every region in the frame">
                all
              </Button>
            )}
          </div>
          {el.film && (
            <div className="flex items-center gap-1">
              {rect ? (
                <Nudges rect={rect} film={el.film} busy={busy} box={box} />
              ) : (
                <Button size="sm" variant="ghost" className="h-6 px-2 text-[12px] text-muted-foreground" disabled={busy} onClick={() => set({ target: wholeFilm(el.film!), pad: 0 })} title="Start from the whole film">
                  Frame by hand
                </Button>
              )}
            </div>
          )}
          <label className="flex items-center gap-2 text-[12px] text-muted-foreground">
            Room
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={room}
              disabled={busy}
              onChange={(e) => setRoom(Number(e.target.value))}
              onPointerUp={() => room !== pad && set({ pad: room })}
              onKeyUp={() => room !== pad && set({ pad: room })}
              className="flex-1"
              aria-label="Room round the target"
            />
            <span className="tc w-8 text-right">{room.toFixed(2)}</span>
          </label>
          <input
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && typed.trim() && typed.trim() !== target) set({ target: typed.trim() });
            }}
            placeholder="rect:x,y,w,h or p1+p2"
            className="tc h-6 w-full rounded border bg-transparent px-1.5 text-[12px] outline-none focus:border-ring"
            aria-label="Target"
            title="A box in film pixels (rect:x,y,w,h) or region names joined by +; Enter sets it"
          />
        </>
      )}
    </li>
  );
}

/** The pan and zoom buttons of a box in the film. */
function Nudges({ rect, film, busy, box }: { rect: Rect; film: { width: number; height: number }; busy: boolean; box: (next: Rect) => void }) {
  return (
    <>
      <IconButton title="Closer" disabled={busy} onClick={() => box(zoomRect(rect, 0.12, film))} icon={<Plus className="size-3" />} />
      <IconButton title="Further out" disabled={busy} onClick={() => box(zoomRect(rect, -0.12, film))} icon={<Minus className="size-3" />} />
      <span className="mx-1 h-4 w-px bg-border" />
      <IconButton title="Left" disabled={busy} onClick={() => box(panRect(rect, -0.1, 0, film))} icon={<ArrowLeft className="size-3" />} />
      <IconButton title="Right" disabled={busy} onClick={() => box(panRect(rect, 0.1, 0, film))} icon={<ArrowRight className="size-3" />} />
      <IconButton title="Up" disabled={busy} onClick={() => box(panRect(rect, 0, -0.1, film))} icon={<ArrowUp className="size-3" />} />
      <IconButton title="Down" disabled={busy} onClick={() => box(panRect(rect, 0, 0.1, film))} icon={<ArrowDown className="size-3" />} />
    </>
  );
}

const seconds = (n: number) => n.toFixed(1);

/**
 * A footage clip a scene plays by reference: in a format other than the composition's own, what to frame it on
 * (Auto leaves it to the format), where no crop of the wide film holds the action, and a tall pass filmed for it.
 */
function FootageFraming({ el, name, slot, format, formatLabel, readOnly, busy, set, onChanged }: { el: FramingElement; name: string; slot: string; format: string; formatLabel: string; readOnly: boolean; busy: boolean; set: (v: { target?: string | null }) => void; onChanged: () => void }) {
  const target = el.formats[format]?.target ?? null;
  const rect = parseRect(target);
  // A target that is a region, everyone, or a box has an option; any other (two regions joined, say) shows as itself, so Auto can reset it.
  const { options, picked } = frameOnChoice(el, target);
  const lost = el.losesAction?.[format] ?? [];
  const plays = !!el.passes?.[format];
  // A comedian's show frames the clip on something else; nothing is filmed for it.
  const simpleShow = useSimpleShow();
  // The pass being filmed: it holds the button until its job has ended (a failed or cancelled one can be filmed again).
  const [jobId, setJobId] = useState<string | null>(null);
  const films = useQuery({ queryKey: ["films"], queryFn: api.films, staleTime: Infinity, enabled: !!jobId });
  const job = films.data?.find((j) => j.id === jobId);
  // Active while queued, checking or filming; a job missing from a loaded list (pruned) is over. Before the list has loaded, it's taken as still going.
  const filming = !!jobId && !plays && (job ? ["queued", "checking", "filming"].includes(job.state) : !films.data);
  const [error, setError] = useState<string | null>(null);
  const queryClient = useQueryClient();
  const pass = useMutation({
    mutationFn: () => api.filmFootagePass(name, slot, { case: el.ref!, format, requestedBy: "ui" }),
    onSuccess: ({ job }) => {
      setJobId(job.id);
      void queryClient.invalidateQueries({ queryKey: ["films"] });
      setError(null);
      onChanged();
    },
    onError: (e) => setError(explain(e).detail),
  });

  return (
    <li className={cn("space-y-1.5 rounded-md border p-2", target !== null && "border-primary/50")}>
      <div className="flex items-center gap-1.5">
        <Crop className="size-3.5 text-muted-foreground" />
        <span className="tc truncate font-medium">{el.label}</span>
        {plays && <span className="tc ml-auto shrink-0 text-[12px] text-muted-foreground">Tall pass plays here</span>}
      </div>
      {!readOnly && (
        <>
          <label className="flex items-center gap-2 text-[12px] text-muted-foreground">
            Frame on
            <select
              value={picked}
              disabled={busy}
              onChange={(e) => {
                const v = e.target.value;
                if (v.startsWith("custom:")) return;
                set({ target: v === "" ? null : v === "rect" ? wholeFilm(el.film!) : v });
              }}
              className="tc h-6 flex-1 rounded-md border bg-transparent px-1 text-[12px]"
              aria-label={`Frame ${el.label} on`}
              title={`What ${formatLabel} frames this clip on; Auto leaves it to the format`}
            >
              {options.map((o) => (
                <option key={o.value ?? ""} value={o.value ?? ""} disabled={o.disabled}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
          {rect && el.film && (
            <div className="flex items-center gap-1">
              <Nudges rect={rect} film={el.film} busy={busy} box={(next) => set({ target: rectTarget(next) })} />
            </div>
          )}
          {lost.length > 0 && !plays && (
            <div className="space-y-1">
              <p className="text-[12px] text-amber-500">Crop loses the action {lost.map((s) => `${seconds(s.from)}–${seconds(s.to)} s`).join(", ")}</p>
              {!simpleShow && <Button size="xs" variant="outline" disabled={!el.ref || pass.isPending || filming} title={el.ref ? `Film this case through ${formatLabel}'s tall view` : "This clip's shot has no case to record again"} onClick={() => pass.mutate()}>
                {filming ? "Filming a tall pass" : "Film a tall pass"}
              </Button>}
              {error && <p className="text-destructive">{error}</p>}
            </div>
          )}
        </>
      )}
    </li>
  );
}

function IconButton({ title, icon, onClick, disabled }: { title: string; icon: React.ReactNode; onClick: () => void; disabled: boolean }) {
  return (
    <Button size="icon" variant="outline" className="size-6" title={title} aria-label={title} disabled={disabled} onClick={onClick}>
      {icon}
    </Button>
  );
}
