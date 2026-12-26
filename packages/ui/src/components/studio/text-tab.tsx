import { Plus } from "lucide-react";
import type { CompositionDetail, CompositionShot, Cue, CueElement } from "@homestudio/contract/api";
import { Button, Notice } from "@/components/parts";
import { DropdownMenuItem, DropdownMenuLabel } from "@/components/ui/dropdown-menu";
import { useLiveAtRest } from "@/lib/live-value";
import { r3, sceneAt } from "./composition-helpers";
import { kindLook } from "./kinds";
import { openLibrary } from "./library-events";
import { PanelMenu } from "./panel-menu";
import { useStudio } from "./studio-context";
import { ownKinds } from "./toolbar";

/**
 * Text (editor-by-hand 849): one button that adds a text, the effects under it, and the kinds this composition already
 * uses behind the panel's ⋯. It follows the playhead itself (shown only while its tab is open): the scene it adds in,
 * and where in it, as the playhead came to rest (a playing one moves it only from scene to scene).
 */
export function TextTab({ detail, onAddNative, onCamera, onCopy, busy }: { detail: CompositionDetail; onAddNative: (k: Cue["kind"]) => void; /** Frames the camera at the playhead; null where the composition has no camera of its own. */ onCamera: (() => void) | null; onCopy: (slot: string, e: CueElement, start: number) => void; busy: boolean }) {
  const time = useLiveAtRest(useStudio().playhead, (t) => sceneAt(detail, t)?.slot ?? "");
  const scene: CompositionShot | undefined = sceneAt(detail, time);
  const kinds = ownKinds(detail, scene?.slot);
  const local = scene ? r3(Math.max(0, Math.min(scene.seconds, time - scene.start))) : 0;
  if (!scene)
    return (
      <div className="p-3">
        <Notice title="Text goes over a picture: add a video first." action={<Button onClick={() => openLibrary("media", "recordings")}>Add a video</Button>} />
      </div>
    );
  const effects = [
    { label: "Zoom in", go: () => onAddNative("zoom") },
    { label: "Highlight", go: () => onAddNative("highlight") },
    ...(onCamera ? [{ label: "Move the camera", go: onCamera }] : []),
  ];
  return (
    <div className="space-y-4 p-3">
      {kinds.length > 0 && (
        <PanelMenu label="More for Text">
          <DropdownMenuLabel>This composition's own</DropdownMenuLabel>
          {kinds.map((k) => (
            <DropdownMenuItem key={k.kind} disabled={busy || !k.here} onSelect={() => k.here && onCopy(scene.slot, k.here, local)}>
              Copy {kindLook(k.kind).label.toLowerCase()}
            </DropdownMenuItem>
          ))}
        </PanelMenu>
      )}
      <Button disabled={busy} onClick={() => onAddNative("caption")} title="Add text at the playhead (T)">
        <Plus className="size-4" /> Add text
      </Button>
      <div>
        <p id="text-effects" className="type-small text-muted-foreground">Effects, at the playhead</p>
        <ul aria-labelledby="text-effects" className="mt-1">
          {effects.map((e) => (
            <li key={e.label}>
              <Button look="bare" className="-mx-2 w-[calc(100%+1rem)] justify-start px-2 text-foreground" disabled={busy} onClick={e.go}>
                {e.label}
              </Button>
            </li>
          ))}
        </ul>
      </div>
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

/** The kinds that can go over the picture, as tiles in their colours: for the recipe page's Text tab. */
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
        {count !== undefined && <span className="tc ml-auto text-[12px] text-muted-foreground">{count}</span>}
      </span>
    </button>
  );
}
