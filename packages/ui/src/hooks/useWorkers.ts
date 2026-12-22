import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";

/** The engine's renderer and workers, read every 30 s unless `poll` is false: what the status dot and Settings show. */
export function useWorkers(poll = true) {
  return useQuery({ queryKey: ["workers"], queryFn: api.workers, refetchInterval: poll ? 30_000 : false });
}
