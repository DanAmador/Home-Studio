import type { ParameterSpec } from "@homestudio/contract";
import { camKeys, lookWords, withLook, type CamLook } from "@homestudio/contract/cam-keys";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { NumberField } from "./fields";

/**
 * Look at, for a producer's camera keys written as `cam` text (a game's rooftop): one row per key,
 * each saying what that key aims at and letting it be picked — a body in the shot, a height over the
 * floor, or a point on it — instead of the middle of the bodies it frames, which hangs off the
 * *lowest* of them and so sinks onto the roof when one is knocked down, launched or grown (the
 * owner's c3 on a composition, 2026-10-23).
 *
 * It sits under the parameter's own text box, which still edits every field: this is the one field
 * that cannot be reasoned about by typing, because the bodies it may name are the shot's.
 */

/** No look: the key aims where every key did before `look` existed. */
const FRAMED = "framed";
const HEIGHT = "height";
const POINT = "point";

/**
 * Whether a text parameter is a producer's camera keys with a `look` field, by the step shape the
 * producer itself declares as the parameter's markup. Any other text parameter is a plain box.
 */
export const isCamText = (spec: ParameterSpec): boolean => spec.type.kind === "text" && typeof spec.type.markup === "string" && spec.type.markup.startsWith("t:who/") && spec.type.markup.includes("/look");

/** What a key's picker is set to. */
const choiceOf = (look: CamLook | undefined): string => (look === undefined ? FRAMED : look.kind === "body" ? `@${look.who}` : look.kind === "height" ? HEIGHT : POINT);

export function CamLookRows({ cam, bodies, onChange }: { cam: string; bodies: string[]; onChange: (cam: string) => void }) {
  const keys = camKeys(cam);
  if (keys.length === 0) return null;
  return (
    <div className="space-y-1 rounded-md border border-dashed bg-card/40 p-1.5">
      <span className="legend">Look at</span>
      {keys.map((key, i) => {
        const look = key.look;
        const choice = choiceOf(look);
        // A body the key's own look names but the shot's data doesn't list stays pickable, so a key read
        // off an older film isn't quietly changed by opening the panel.
        const whom = [...new Set([...bodies, ...(look?.kind === "body" ? [look.who] : [])])];
        const set = (next: CamLook | null) => onChange(withLook(cam, i, next));
        return (
          <div key={i} className="space-y-1">
            <div className="flex items-center gap-1.5">
              <span className="tc shrink-0 text-[10px] text-muted-foreground" title={key.text}>
                {key.at}s · {key.who.join("&")}
              </span>
              <Select
                value={choice}
                onValueChange={(v) => set(v === FRAMED ? null : v === HEIGHT ? { kind: "height", metres: 1.6 } : v === POINT ? { kind: "point", x: 0, z: 0 } : { kind: "body", who: v.slice(1) })}
              >
                <SelectTrigger size="sm" className="ml-auto h-7 max-w-52 text-xs" aria-label={`What the camera key at ${key.at}s looks at`}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={FRAMED}>the bodies it frames</SelectItem>
                  {whom.map((who) => (
                    <SelectItem key={who} value={`@${who}`}>
                      {who}
                    </SelectItem>
                  ))}
                  <SelectItem value={HEIGHT}>a height over the floor</SelectItem>
                  <SelectItem value={POINT}>a point on the floor</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {look?.kind === "height" && <NumberField value={look.metres} onChange={(metres) => set({ kind: "height", metres })} unit="m over the floor" min={0} max={20} step={0.1} />}
            {look?.kind === "point" && (
              <div className="flex items-center gap-1.5">
                <NumberField value={look.x} onChange={(x) => set({ kind: "point", x, z: look.z })} unit="x" step={0.5} className="w-20" />
                <NumberField value={look.z} onChange={(z) => set({ kind: "point", x: look.x, z })} unit="z" step={0.5} className="w-20" />
                <span className="tc text-[10px] text-muted-foreground">metres from origin</span>
              </div>
            )}
            {look?.kind === "body" && <span className="tc text-[10px] text-muted-foreground">{lookWords(look)}: it follows that body, so a knock-down or a card never drops the frame to the floor.</span>}
          </div>
        );
      })}
    </div>
  );
}
