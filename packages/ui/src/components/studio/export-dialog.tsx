import type { CompositionDetail } from "@homestudio/contract/api";
import { rowTitle } from "@homestudio/contract/rows";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { titleOf } from "./composition-helpers";
import { RenderPanel, type RenderSpans } from "./project-panels";
import { useStudio } from "./studio-context";

/** Export, small: what, format, quality, language, then Export, and the last 3 exports (the Render panel in its dialog shape). */
export function ExportDialog({ open, onOpenChange, renderSpans, onFraming }: { open: boolean; onOpenChange: (open: boolean) => void; renderSpans: RenderSpans; /** Shows a format on the picture, where its framing is checked. */ onFraming: (format: string) => void }) {
  const { name, detail } = useStudio();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md gap-3">
        <DialogHeader>
          <DialogTitle>Export {titleOf(detail as CompositionDetail, name)}</DialogTitle>
        </DialogHeader>
        {!!detail.rows?.hidden?.length && <p className="type-small text-muted-foreground">Hidden rows are left out: {new Intl.ListFormat("en").format(detail.rows.hidden.map((r) => rowTitle(r)))}.</p>}
        <RenderPanel
          name={detail.name}
          formats={detail.formats.map((f) => f.id)}
          languages={detail.languages}
          seconds={detail.seconds}
          spans={renderSpans}
          dialog={{ onFraming: (f) => { onFraming(f); onOpenChange(false); } }}
        />
      </DialogContent>
    </Dialog>
  );
}
