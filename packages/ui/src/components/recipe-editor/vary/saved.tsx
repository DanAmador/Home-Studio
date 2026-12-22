import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bookmark, BookmarkPlus } from "lucide-react";
import type { SavedValues } from "@homestudio/contract/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { api, explain } from "@/lib/api";

/** Values of the producer's value types saved by name (a weapon), and how to save or drop one. */
export interface SavedCtx {
  values: SavedValues;
  save(type: string, name: string, value: unknown): Promise<void>;
  remove(type: string, name: string): Promise<void>;
}

const NONE: SavedValues = {};

export function useSavedValues(producer: string): SavedCtx {
  const queryClient = useQueryClient();
  const key = ["values", producer];
  const query = useQuery({ queryKey: key, queryFn: () => api.values(producer), staleTime: 60_000 });
  const saving = useMutation({
    mutationFn: ({ type, name, value }: { type: string; name: string; value: unknown }) =>
      value === undefined ? api.removeValue(producer, type, name) : api.saveValue(producer, type, name, value),
    onSuccess: (values) => queryClient.setQueryData(key, values),
  });
  const { mutateAsync } = saving;
  const values = query.data ?? NONE;
  // One object while nothing changes, so the editors memoised on it don't redraw every render.
  return useMemo(
    () => ({
      values,
      save: async (type: string, name: string, value: unknown) => void (await mutateAsync({ type, name, value })),
      remove: async (type: string, name: string) => void (await mutateAsync({ type, name, value: undefined })),
    }),
    [values, mutateAsync],
  );
}

/** Saves one value under a name, from a small popover: the name, then Save. */
export function SaveValue({ saved, type, value }: { saved: SavedCtx; type: string; value: unknown }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const taken = name.trim() !== "" && Object.hasOwn(saved.values[type] ?? {}, name.trim());
  const save = async () => {
    try {
      await saved.save(type, name.trim(), value);
      setOpen(false);
      setName("");
      setError(null);
    } catch (e) {
      setError(explain(e).detail);
    }
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" aria-label="Save for any recipe" title="Save to use in any recipe" className="grid size-5 shrink-0 place-items-center rounded text-muted-foreground hover:text-foreground">
          <BookmarkPlus className="size-3" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-64 space-y-2 p-3">
        <p className="text-xs text-muted-foreground">Save it by a name, to pick it in any recipe that takes a {type}.</p>
        <form
          className="flex gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) void save();
          }}
        >
          <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Home-run bat" className="h-7 text-xs" maxLength={80} />
          <Button type="submit" size="sm" className="h-7" disabled={!name.trim()}>
            {taken ? "Replace" : "Save"}
          </Button>
        </form>
        {error && <p className="text-xs text-destructive">{error}</p>}
      </PopoverContent>
    </Popover>
  );
}

/** Picks a saved value of a type; nothing shows while none is saved. */
export function SavedPicker({ saved, type, onPick, label = "Saved" }: { saved: SavedCtx; type: string; onPick: (value: unknown, name: string) => void; label?: string }) {
  const [open, setOpen] = useState(false);
  const names = Object.keys(saved.values[type] ?? {});
  if (names.length === 0) return null;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" className="tc inline-flex h-6 items-center gap-1 rounded-md border border-dashed px-1.5 text-[10.5px] text-muted-foreground outline-none transition-colors hover:border-foreground/40 hover:text-foreground">
          <Bookmark className="size-3" /> {label}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-64 p-1">
        {names.map((name) => (
          <button
            key={name}
            type="button"
            onClick={() => {
              onPick(structuredClone(saved.values[type]![name]), name);
              setOpen(false);
            }}
            className="block w-full truncate rounded px-2 py-1.5 text-left text-xs hover:bg-accent"
          >
            {name}
          </button>
        ))}
      </PopoverContent>
    </Popover>
  );
}
