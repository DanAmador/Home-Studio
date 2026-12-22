import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { AppliedLook, BrandKit, CompositionDetail, ProducerSummary, SaveBrandKit } from "@homestudio/contract/api";
import { MadeBy } from "@/components/MadeBy";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api, explain, retryReach } from "@/lib/api";
import { fontStack, useGoogleFonts } from "@/lib/brand-fonts";
import { cn } from "@/lib/utils";
import { useStudio } from "./studio-context";

/** The title a look puts on its cards unless another is written: the composition's title, none when that is only its name. */
export const lookTitle = (d: Pick<CompositionDetail, "name" | "title">): string => (d.title && d.title !== d.name ? d.title : "");

/** What the top bar says once a look is on: the brand and the parts it put there ("Night Owls look on: title card, captions, tag, end card"). */
export function lookSaid(look: Pick<AppliedLook, "brand" | "title" | "end" | "captions" | "tag">): string {
  const parts = [...(look.title ? ["title card"] : []), ...(look.captions ? ["captions"] : []), ...(look.tag ? ["tag"] : []), ...(look.end ? ["end card"] : [])];
  return `${look.brand.name} look on: ${parts.join(", ")}`;
}

const FIELD = "h-7 text-[12px]";

/** Which brand kit a composition carries and which producer gave it as default (618), for "from <Producer>". */
export function lookOrigin(
  meta: Record<string, string> | undefined,
  producers: readonly Pick<ProducerSummary, "id" | "name" | "brand">[],
): { brand: string | null; fromProducer: string | null } {
  if (meta?.brand) {
    const fromId = meta.brandFrom?.trim() || null;
    const fromProducer = fromId ? (producers.find((p) => p.id === fromId)?.name ?? fromId) : null;
    return { brand: meta.brand, fromProducer };
  }
  const prodId = meta?.producer?.trim();
  const prod = prodId ? producers.find((p) => p.id === prodId) : undefined;
  if (prod?.brand) return { brand: prod.brand, fromProducer: prod.name };
  return { brand: null, fromProducer: null };
}

/**
 * The Look popover's body: the store's brand kits to pick from, the words the look's cards say, and Apply,
 * which dresses the composition in the kit's look (a title card, captions lit word by word in the brand's
 * lettering, a name tag over the first footage scene, an end card with its picture) as one change Undo takes
 * back. `onDone` closes the popover once the look is on.
 */
export function LookPicker({ onDone }: { onDone: () => void }) {
  const { name, detail, run, busy, say } = useStudio();
  const brands = useQuery({ queryKey: ["brands"], queryFn: api.brands, retry: retryReach });
  const producers = useQuery({ queryKey: ["producers"], queryFn: api.producers, retry: retryReach, staleTime: 60_000 });
  const origin = lookOrigin(detail.meta, producers.data ?? []);
  const kits = brands.data?.brands ?? [];
  const [picked, setPicked] = useState<string | null>(null);
  const kit = kits.find((k) => k.id === (picked ?? origin.brand)) ?? kits[0];
  // Each kit's name in its own lettering, its tagline in its text font, as its cards will say them.
  useGoogleFonts(kits.flatMap((k) => [k.fonts.display, k.fonts.text]));
  const [title, setTitle] = useState(() => lookTitle(detail));
  const [performer, setPerformer] = useState("");
  const [call, setCall] = useState("");
  const [applying, setApplying] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // The kit being made (null) or written over (its id), 352: what Claude's `save_brand` does, on the page.
  const [editing, setEditing] = useState<string | null | undefined>(undefined);

  const apply = async () => {
    if (!kit) return;
    setApplying(true);
    setProblem(null);
    // `run` keeps the change on the Undo stack and answers null when it failed; what was put on, or why not, is kept here.
    const got: { look?: AppliedLook; error?: unknown } = {};
    const done = await run(async () => {
      try {
        got.look = await api.applyLook(name, { brand: kit.id, title: title.trim() || undefined, performer: performer.trim() || undefined, call: call.trim() || undefined });
        return got.look.composition;
      } catch (e) {
        got.error = e;
        throw e;
      }
    });
    setApplying(false);
    if (done && got.look) {
      say(lookSaid(got.look));
      onDone();
    } else setProblem(explain(got.error).detail);
  };

  if (brands.isPending) return <p className="text-xs text-muted-foreground">Reading the brand kits…</p>;
  if (brands.isError) return <p className="text-xs text-destructive">{explain(brands.error).detail}</p>;
  if (editing !== undefined)
    return (
      <BrandForm
        kit={editing === null ? null : (kits.find((k) => k.id === editing) ?? null)}
        taken={kits.map((k) => k.id)}
        onDone={(saved) => {
          setEditing(undefined);
          if (saved) setPicked(saved);
        }}
      />
    );
  if (!kits.length)
    return (
      <div className="flex flex-col gap-2">
        <p className="text-xs text-muted-foreground">No brand kit yet.</p>
        <Button size="sm" variant="outline" className="h-7" onClick={() => setEditing(null)}>
          New brand kit…
        </Button>
      </div>
    );
  return (
    <div className="flex flex-col gap-2.5">
      {origin.fromProducer && kit?.id === origin.brand && (
        <p className="text-[11px] text-muted-foreground">from {origin.fromProducer}</p>
      )}
      <div className="flex max-h-48 flex-col gap-1 overflow-y-auto" role="radiogroup" aria-label="Brand kit">
        {kits.map((k) => (
          <KitRow key={k.id} kit={k} on={k.id === kit?.id} onPick={() => setPicked(k.id)} />
        ))}
      </div>
      <div className="flex items-center gap-2 text-[11px]">
        {/* What last wrote the picked kit (352). */}
        <MadeBy madeBy={kit?.madeBy} verb="Saved" className="min-w-0 flex-1 truncate" />
        <button type="button" className="ml-auto text-muted-foreground underline-offset-2 hover:text-foreground hover:underline" onClick={() => setEditing(kit?.id ?? null)} disabled={!kit}>
          Edit kit
        </button>
        <button type="button" className="text-muted-foreground underline-offset-2 hover:text-foreground hover:underline" onClick={() => setEditing(null)}>
          New kit…
        </button>
      </div>
      <label className="flex flex-col gap-1 text-[11px] text-muted-foreground">
        Title
        <Input value={title} onChange={(e) => setTitle(e.target.value)} className={FIELD} />
      </label>
      <label className="flex flex-col gap-1 text-[11px] text-muted-foreground">
        Name tag
        <Input value={performer} onChange={(e) => setPerformer(e.target.value)} placeholder="Name" className={FIELD} />
      </label>
      <label className="flex flex-col gap-1 text-[11px] text-muted-foreground">
        End card
        <Input value={call} onChange={(e) => setCall(e.target.value)} placeholder={kit?.call ?? "Call to action"} className={FIELD} />
      </label>
      {problem && <p className="text-xs text-destructive">{problem}</p>}
      <Button size="sm" className="h-7" disabled={!kit || busy || applying} onClick={() => void apply()} title="Apply look">
        {applying ? "Putting the look on…" : `Apply ${kit?.name ?? ""} look`}
      </Button>
    </div>
  );
}

/** A kit's id from its name: lowercase letters, digits and single dashes, as the engine names its file. */
export const brandId = (name: string): string =>
  name.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);

const COLOURS: { key: keyof SaveBrandKit["colours"]; label: string }[] = [
  { key: "background", label: "Ground" },
  { key: "title", label: "Title" },
  { key: "shadow", label: "Shadow" },
  { key: "text", label: "Text" },
];

/** A brand kit made or written over whole (352): its name, tagline, colours, fonts (any Google Fonts family) and call, as `save_brand` takes them. */
function BrandForm({ kit, taken = [], onDone }: { kit: BrandKit | null; taken?: string[]; onDone: (saved: string | null) => void }) {
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<SaveBrandKit>(() =>
    kit ? { name: kit.name, tagline: kit.tagline, colours: kit.colours, fonts: kit.fonts, call: kit.call } : { name: "", colours: { background: "#111111", title: "#FFE51A", shadow: "#E9418C", text: "#FFFFFF" }, fonts: { display: "Lilita One" } },
  );
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const id = kit?.id ?? brandId(draft.name);
  const save = async () => {
    // A new kit never writes over one there is: the page always may, so it asks for another name instead.
    if (!kit && taken.includes(id)) return setProblem(`There is a brand kit "${id}" already: edit that one, or name this one otherwise.`);
    setSaving(true);
    setProblem(null);
    try {
      const saved = await api.saveBrand(id, { ...draft, tagline: draft.tagline?.trim() || undefined, call: draft.call?.trim() || undefined, fonts: { display: draft.fonts.display, ...(draft.fonts.text?.trim() ? { text: draft.fonts.text.trim() } : {}) } });
      await queryClient.invalidateQueries({ queryKey: ["brands"] });
      onDone(saved.id);
    } catch (e) {
      setProblem(explain(e).detail);
    } finally {
      setSaving(false);
    }
  };
  const text = (label: string, value: string | undefined, set: (v: string) => void, placeholder?: string) => (
    <label className="flex flex-col gap-1 text-[11px] text-muted-foreground">
      {label}
      <Input value={value ?? ""} onChange={(e) => set(e.target.value)} placeholder={placeholder} className={FIELD} />
    </label>
  );
  return (
    <div className="flex flex-col gap-2" aria-label={kit ? `Edit the brand kit ${kit.name}` : "A new brand kit"}>
      {text("Name", draft.name, (name) => setDraft({ ...draft, name }), "Name")}
      {text("Tagline", draft.tagline, (tagline) => setDraft({ ...draft, tagline }), "Tagline")}
      <div className="flex gap-2">
        {COLOURS.map((c) => (
          <label key={c.key} className="flex flex-1 flex-col items-center gap-1 text-[10.5px] text-muted-foreground">
            <input type="color" value={draft.colours[c.key] ?? "#000000"} onChange={(e) => setDraft({ ...draft, colours: { ...draft.colours, [c.key]: e.target.value.toUpperCase() } })} className="h-7 w-full cursor-pointer rounded border bg-transparent" aria-label={`${c.label} colour`} />
            {c.label}
          </label>
        ))}
      </div>
      {text("Display font", draft.fonts.display, (display) => setDraft({ ...draft, fonts: { ...draft.fonts, display } }), "Font")}
      {text("Text font", draft.fonts.text, (t) => setDraft({ ...draft, fonts: { ...draft.fonts, text: t } }), "Font")}
      {text("End card", draft.call, (call) => setDraft({ ...draft, call }), "Call to action")}
      {problem && <p className="text-xs text-destructive">{problem}</p>}
      <div className="flex gap-2">
        <Button size="sm" variant="ghost" className="h-7 flex-1" onClick={() => onDone(null)}>
          Cancel
        </Button>
        <Button size="sm" className="h-7 flex-1" disabled={saving || !id || !draft.fonts.display.trim()} onClick={() => void save()} title={kit ? "Save kit" : "Make kit"}>
          {saving ? "Saving…" : kit ? "Save kit" : "Make kit"}
        </Button>
      </div>
    </div>
  );
}

/** A brand kit to pick: its colours on its own ground, its name in its display font and tagline in its text font, and its picture when it has one. */
function KitRow({ kit, on, onPick }: { kit: BrandKit; on: boolean; onPick: () => void }) {
  const c = kit.colours;
  return (
    <button
      type="button"
      role="radio"
      aria-checked={on}
      onClick={onPick}
      className={cn("tc flex items-center gap-2 rounded-md border p-1.5 text-left", on ? "border-ring bg-accent/50" : "hover:bg-accent/30")}
    >
      <span className="flex h-8 w-12 shrink-0 items-end gap-0.5 rounded-sm p-1" style={{ background: `linear-gradient(135deg, ${c.background}, ${c.backgroundTo ?? c.background})` }} title="Colours">
        {[c.title, c.shadow, c.text].map((colour, i) => (
          <span key={i} className="size-2 rounded-full ring-1 ring-black/20" style={{ background: colour }} />
        ))}
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-sm leading-tight" style={{ fontFamily: fontStack(kit.fonts.display) }} title={`${kit.name}, in ${kit.fonts.display}`}>
          {kit.name}
        </span>
        {kit.tagline && (
          <span className="truncate text-[11px] text-muted-foreground" style={{ fontFamily: fontStack(kit.fonts.text ?? kit.fonts.display) }}>
            {kit.tagline}
          </span>
        )}
      </span>
      {kit.picture && <img src={api.brandPicture(kit.id)} alt="" className="size-8 shrink-0 rounded-sm object-cover" />}
    </button>
  );
}
