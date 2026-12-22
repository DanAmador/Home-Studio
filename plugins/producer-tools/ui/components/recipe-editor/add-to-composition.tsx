import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Clapperboard } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { api, explain } from "@/lib/api";
import { compositionsOf } from "@/lib/producers";
import { compositionsHref } from "@/lib/route";
import type { Span } from "./marks/model";

/**
 * Puts a shot into a composition, new or existing (issue #30), with its marks as cues. A page that
 * knows the shot's events says where each mark pinned to one sits.
 */
export function AddToComposition({ producer, shot, spans }: { producer: string; shot: string | null; spans?: Map<string, Span> }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [about, setAbout] = useState("");
  const [error, setError] = useState<string | null>(null);
  const queryClient = useQueryClient();
  const list = useQuery({ queryKey: ["compositions"], queryFn: api.compositions, enabled: open });
  if (!shot) return null;
  // Without the page's spans (no data track read), a mark pinned to an event comes in to be placed by hand.
  const placed = Object.fromEntries([...(spans ?? [])].filter(([, s]) => !s.orphan).map(([id, s]) => [id, { from: s.from, to: s.to }]));
  const where = { [`${producer}/${shot}`]: placed };
  const go = async (work: () => Promise<{ name: string }>) => {
    try {
      const made = await work();
      void queryClient.invalidateQueries({ queryKey: ["compositions"] });
      window.location.hash = compositionsHref(producer, made.name);
    } catch (e) {
      setError(explain(e).detail);
    }
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button size="sm" variant="outline" className="h-7">
          <Clapperboard className="size-3.5" /> Add to composition
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 space-y-2 p-3 text-xs">
        <form
          className="flex flex-wrap gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            if (name) void go(() => api.newComposition({ name, shots: [{ producer, shot }], spans: where, about }));
          }}
        >
          <Input value={name} onChange={(e) => setName(e.target.value.toLowerCase().replace(/[^a-z0-9-]+/g, "-"))} placeholder="a new one's name" className="tc h-7 text-xs" />
          <Button type="submit" size="sm" className="h-7" disabled={!name}>
            New
          </Button>
          {name && <Input value={about} onChange={(e) => setAbout(e.target.value)} placeholder="what is this video for?" aria-label="What is this video for?" className="h-7 text-xs" />}
        </form>
        {compositionsOf(list.data ?? [], producer).map((c) => (
          <button key={c.name} type="button" onClick={() => void go(() => api.addShots(c.name, [{ producer, shot }], where))} className="tc block w-full truncate rounded px-2 py-1.5 text-left hover:bg-accent">
            {c.name} <span className="text-muted-foreground">· {c.shots} shots</span>
          </button>
        ))}
        {error && <p className="text-destructive">{error}</p>}
      </PopoverContent>
    </Popover>
  );
}
