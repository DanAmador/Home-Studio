import { useQuery } from "@tanstack/react-query";
import { Progress } from "@/components/parts";
import { api, retryReach } from "@/lib/api";

/** While the engine reads the library for the first time after it started (856): that it does, and how far it is. Nothing once it's read. */
export function LibraryReading({ className }: { className?: string }) {
  const { data } = useQuery({
    queryKey: ["library-reading"],
    queryFn: api.libraryReading,
    retry: retryReach,
    staleTime: Infinity,
    refetchInterval: (q) => (q.state.data?.reading ? 500 : false),
  });
  const reading = data?.reading;
  if (!reading) return null;
  const { done, total } = reading;
  return (
    <div data-testid="library-reading" className={className}>
      <Progress label={total ? `Reading your library: ${done} of ${total}` : "Reading your library"} value={total ? (done / total) * 100 : null} />
    </div>
  );
}
