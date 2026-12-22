import type { ProducerSummary } from "@homestudio/contract/api";
import { FilmsIndicator } from "../components/FilmJobs";
import { Workers } from "../components/Workers";

/** Settings → Engine: the films running, and the renderers and workers, each one opened to pause its filming. */
export function EngineWorkers({ producers }: { producers: ProducerSummary[] }) {
  return (
    <>
      <FilmsIndicator producer={null} />
      <div className="space-y-1.5">
        <p className="text-muted-foreground">Renderers and workers: open one to pause its filming</p>
        <div className="[&>div]:justify-start">
          <Workers producers={producers} producer={null} poll={false} />
        </div>
      </div>
    </>
  );
}
