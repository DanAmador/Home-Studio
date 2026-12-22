import type { CompositionDetail, CompositionShot, Cue, CueElement } from "@homestudio/contract/api";
import { useLiveAtRest } from "@/lib/live-value";
import { r3, sceneAt } from "./composition-helpers";
import { kindLook } from "./kinds";
import { useStudio } from "./studio-context";
import { addLabel, NATIVE_KINDS, ownKinds } from "./toolbar";

/** What can go over the pictures: HomeStudio's own cues, and more of the kinds this project already uses. */
/** It follows the playhead itself (shown only while its tab is open): the scene it adds in, and where in it, as the playhead came to rest (a playing one moves it only from scene to scene). */
export function TextTab({ detail, onAddNative, onCopy, busy }: { detail: CompositionDetail; onAddNative: ((k: Cue["kind"]) => void) | null; onCopy: (slot: string, e: CueElement, start: number) => void; busy: boolean }) {
  const time = useLiveAtRest(useStudio().playhead, (t) => sceneAt(detail, t)?.slot ?? "");
  const scene: CompositionShot | undefined = sceneAt(detail, time);
  const kinds = ownKinds(detail, scene?.slot);
  const local = scene ? r3(Math.max(0, Math.min(scene.seconds, time - scene.start))) : 0;
  return (
    <div className="space-y-4 p-3">
      {onAddNative && (
        <KindGrid items={NATIVE_KINDS.map((k) => ({ kind: k, label: addLabel(k), disabled: busy || !scene, onClick: () => onAddNative(k) }))} />
      )}
      {kinds.length > 0 && (
        <div className="space-y-1.5">
          <p className="legend">This composition's own</p>
          <KindGrid
            items={kinds.map((k) => ({
              kind: k.kind,
              count: k.count,
              disabled: busy || !scene || !k.here,
              title: `Copy ${k.kind}`,
              onClick: () => scene && k.here && onCopy(scene.slot, k.here, local),
            }))}
          />
        </div>
      )}
    </div>
  );
}

/** One kind a grid offers: what it adds, and whether it can now. */
export interface KindTile {
  kind: string;
  /** Its name here; unsaid, the kind's own. */
  label?: string;
  count?: number;
  disabled?: boolean;
  title?: string;
  onClick: () => void;
}

/** The kinds that can go over the picture, as tiles in their colours: the Text tab's on both editors (the composition studio and the recipe page). */
export function KindGrid({ items }: { items: KindTile[] }) {
  return (
    <div className="grid grid-cols-2 gap-1.5">
      {items.map((t) => (
        <KindButton key={t.kind} {...t} />
      ))}
    </div>
  );
}

export function KindButton({ kind, label, count, disabled, onClick, title }: KindTile) {
  const look = kindLook(kind);
  const Icon = look.icon;
  const name = label ?? look.label;
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      title={title ?? `Add ${look.label.toLowerCase()}`}
      className="group/kind flex flex-col items-start gap-2 rounded-lg border bg-card/60 p-2.5 text-left transition-colors hover:border-white/20 hover:bg-accent disabled:pointer-events-none disabled:opacity-40"
    >
      <span className="grid size-7 place-items-center rounded-md text-black/80" style={{ background: look.color }}>
        <Icon className="size-4" />
      </span>
      <span className="flex w-full items-baseline gap-1 text-[12px]">
        {name}
        {count !== undefined && <span className="tc ml-auto text-[10px] text-muted-foreground">{count}</span>}
      </span>
    </button>
  );
}
