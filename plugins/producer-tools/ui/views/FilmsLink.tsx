import { Clapperboard } from "lucide-react";
import { filmsHref } from "./ExportsFilms";

/** Exports, beside its list switch: the way to the films page, where Films & takes moved from here. */
export function FilmsLink() {
  return (
    <a href={filmsHref()} title="The takes the producers' Editors film" className="inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs text-muted-foreground hover:text-foreground">
      <Clapperboard aria-hidden className="size-3.5" /> Films & takes
    </a>
  );
}
