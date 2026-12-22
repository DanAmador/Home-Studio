import { useEffect, useRef, useState } from "react";
import { BookmarkPlus, Loader2 } from "lucide-react";
import type { CompositionDetail, CompositionShot, CompositionVariable, VariableValue } from "@homestudio/contract/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import type { madeOfSaid } from "@/lib/hyperframes";
import type { Run } from "./composition-helpers";

/**
 * A scene recipe's scene (CONTEXT.md, "Shot"): its `variable` parameters are the scene's HyperFrames
 * variables, set per use here and played at once, with no film. Each change is one change Undo takes
 * back; typing commits once it pauses.
 */
export function SceneVariables({ detail, scene, run }: { detail: CompositionDetail; scene: CompositionShot; run: Run }) {
  return (
    <div className="space-y-2">
      <p className="text-[12px] text-muted-foreground">
        The scene recipe <span className="text-foreground">{scene.recipe}</span>
        {scene.variables.length ? ". Its words and settings below play as you change them, with no film." : ", with nothing to set here: change its recipe's other settings by filming its case again."}
      </p>
      <VariableRows detail={detail} scene={scene} run={run} />
    </div>
  );
}

/** A scene's declared variables, one row each, as its type says; each change is one change Undo takes back. */
export function VariableRows({ detail, scene, run }: { detail: CompositionDetail; scene: CompositionShot; run: Run }) {
  const set = (id: string, value: VariableValue) => void run(() => api.setVariables(detail.name, { slot: scene.slot, values: { [id]: value } }));
  return (
    <>
      {scene.variables.map((v) => (
        <VariableRow key={`${scene.slot}:${v.id}`} variable={v} value={scene.values[v.id] ?? v.default} onCommit={(value) => set(v.id, value)} />
      ))}
    </>
  );
}

const PAUSE_MS = 600;

/** One variable, edited as its type says: text and numbers commit as typing pauses, or on Enter and leaving the field. */
function VariableRow({ variable: v, value, onCommit }: { variable: CompositionVariable; value: VariableValue; onCommit: (value: VariableValue) => void }) {
  const [draft, setDraft] = useState(String(value));
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const said = useRef(String(value));
  // A value changed elsewhere (Undo, another session) shows; one this field just sent is already here.
  useEffect(() => {
    if (String(value) === said.current) return;
    said.current = String(value);
    setDraft(String(value));
  }, [value]);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);
  const typed = (text: string) => (v.type === "number" ? Number(text) : text);
  const commit = (text: string) => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (text === said.current || (v.type === "number" && !Number.isFinite(Number(text)))) return;
    said.current = text;
    onCommit(typed(text));
  };
  const later = (text: string) => {
    setDraft(text);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => commit(text), PAUSE_MS);
  };
  const id = `variable-${v.id}`;
  return (
    <label htmlFor={id} className="flex items-center gap-2">
      <span className="w-20 shrink-0 truncate text-[12px] text-muted-foreground" title={v.id}>
        {v.label}
      </span>
      {v.type === "boolean" ? (
        <Switch id={id} checked={value === true} onCheckedChange={(on) => onCommit(on)} />
      ) : v.type === "enum" ? (
        <select id={id} value={String(value)} onChange={(e) => onCommit(e.target.value)} className="tc h-7 flex-1 rounded-md border bg-card px-1.5 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring">
          {(v.options ?? []).map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      ) : v.type === "color" ? (
        <span className="flex flex-1 items-center gap-2">
          <input id={id} type="color" value={draft} onChange={(e) => later(e.target.value)} className="h-7 w-10 cursor-pointer rounded border bg-card" />
          <span className="tc text-[12px] text-muted-foreground">{draft}</span>
        </span>
      ) : (
        <Input
          id={id}
          type={v.type === "number" ? "number" : "text"}
          value={draft}
          min={v.min}
          max={v.max}
          step={v.step}
          onChange={(e) => later(e.target.value)}
          onBlur={() => commit(draft)}
          onKeyDown={(e) => {
            if (e.key === "Enter") commit(draft);
            if (e.key === "Escape") setDraft(said.current);
          }}
          className={cn("h-7 flex-1 text-xs md:text-xs")}
        />
      )}
    </label>
  );
}

/** An authored scene (CONTEXT.md): HTML written for this composition alone, edited in place; "Make it a recipe" to use it again. */
export function AuthoredScene({ detail, scene, run }: { detail: CompositionDetail; scene: CompositionShot; run: Run }) {
  const [recipe, setRecipe] = useState(scene.slot);
  const [busy, setBusy] = useState(false);
  const ok = /^[a-z0-9]+(-[a-z0-9]+)*$/.test(recipe);
  return (
    <div className="space-y-2">
      <p className="text-[12px] text-muted-foreground">An authored scene: HyperFrames HTML written for this composition alone; its words are under Words. Make it a recipe to use it in other compositions, its variables set per use.</p>
      <form
        className="flex items-center gap-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          if (!ok || busy) return;
          setBusy(true);
          void run(async () => (await api.makeSceneRecipe(detail.name, scene.slot, recipe)).composition).finally(() => setBusy(false));
        }}
      >
        <Input value={recipe} onChange={(e) => setRecipe(e.target.value.trim())} aria-label="The recipe's name" className="h-7 flex-1 text-xs md:text-xs" />
        <Button type="submit" size="xs" variant="outline" disabled={!ok || busy} title="Film it as a recipe, play it here">
          {busy ? <Loader2 className="size-3 animate-spin motion-reduce:animate-none" /> : <BookmarkPlus className="size-3" />} Make it a recipe
        </Button>
      </form>
    </div>
  );
}

/**
 * What a scene made from a block of HyperFrames' registry says of itself (HomeStudio#124): what it came from and the
 * components applied to it, then the settings the block declares, which play as they change. 147 of the registry's 210
 * blocks declare none, and then it says so rather than showing an empty list.
 */
export function BlockScene({ detail, scene, run, made }: { detail: CompositionDetail; scene: CompositionShot; run: Run; made: NonNullable<ReturnType<typeof madeOfSaid>> }) {
  return (
    <div className="space-y-2">
      <p className="text-[12px] text-muted-foreground">
        From {made.from}.{made.components.length > 0 && <Components made={made} />}
      </p>
      {scene.variables.length ? <VariableRows detail={detail} scene={scene} run={run} /> : <p className="text-[12px] text-muted-foreground">It declares nothing to set.</p>}
    </div>
  );
}

/** The components applied to a scene, in the order they were applied, each by its title with its registry name under the pointer. */
export function Components({ made }: { made: NonNullable<ReturnType<typeof madeOfSaid>> }) {
  return (
    <>
      {" "}
      With{" "}
      {made.components.map((c, i) => (
        <span key={c.name}>
          {i > 0 && ", "}
          <span className="text-foreground" title={c.name}>
            {c.title}
          </span>
        </span>
      ))}{" "}
      applied.
    </>
  );
}
