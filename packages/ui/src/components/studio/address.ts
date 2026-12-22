import { useCallback, useEffect, useState } from "react";

/**
 * What the studio keeps in the address beside the page: what's picked and the format on the monitor,
 * so a reload or a shared link opens on the same thing. Changed in place, without a history entry for
 * every pick.
 */

function params(): URLSearchParams {
  return new URLSearchParams(window.location.hash.split("?")[1] ?? "");
}

export function writeParams(patch: Record<string, string | null>): void {
  const [path = ""] = window.location.hash.split("?");
  const p = params();
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) p.delete(k);
    else p.set(k, v);
  }
  const q = p.toString();
  history.replaceState(null, "", `${path}${q ? `?${q}` : ""}`);
}

/** A value kept in the address under `key`; the address changing (back, a link) changes it too. */
export function useAddressParam(key: string): [string | null, (v: string | null) => void] {
  const [value, setValue] = useState<string | null>(() => params().get(key));
  useEffect(() => {
    const on = () => setValue(params().get(key));
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, [key]);
  const set = useCallback(
    (v: string | null) => {
      setValue(v);
      writeParams({ [key]: v });
    },
    [key],
  );
  return [value, set];
}
