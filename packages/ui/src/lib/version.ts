/** What the engine says of the running app. */
export interface AppVersion {
  version: string;
  storeVersion: number;
  /** The Setup choice persisted in homestudio.config.json (770), when set. */
  updateNotice?: boolean;
}

/** Where releases are announced. Asked only when the owner turned the notice on in Setup or Settings. */
export const RELEASES_URL = "https://api.github.com/repos/DanAmador/Home-Studio/releases/latest";
export const RELEASES_PAGE_URL = "https://github.com/DanAmador/Home-Studio/releases/latest";
export const NOTICE_KEY = "homestudio.updateNotice";

const parts = (v: string) => (/^v?(\d+)\.(\d+)\.(\d+)/.exec(v) ?? []).slice(1).map(Number);

/** Whether `latest` is a newer x.y.z than `current`; anything that is not a plain version is never newer. */
export function isNewer(latest: string, current: string): boolean {
  const [a, b] = [parts(latest), parts(current)];
  if (a.length !== 3 || b.length !== 3) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i]! > b[i]!;
  return false;
}

/** The newest released version, or null when it cannot be read. Sends nothing about this install. */
export async function latestRelease(fetcher: typeof fetch = fetch): Promise<string | null> {
  try {
    const res = await fetcher(RELEASES_URL, { headers: { accept: "application/vnd.github+json" } });
    if (!res.ok) return null;
    const tag = ((await res.json()) as { tag_name?: unknown }).tag_name;
    return typeof tag === "string" ? tag.replace(/^v/, "") : null;
  } catch {
    return null;
  }
}
