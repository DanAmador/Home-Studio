/** The last answer of a list, kept per browser, so a page opens on it while the fresh one is fetched (599). */
export const lastSeen = <T>(key: string): T | undefined => {
  try {
    const raw = localStorage.getItem(`homestudio:last:${key}`);
    return raw ? (JSON.parse(raw) as T) : undefined;
  } catch {
    return undefined;
  }
};

export const keepSeen = (key: string, value: unknown): void => {
  try {
    localStorage.setItem(`homestudio:last:${key}`, JSON.stringify(value));
  } catch {
    // no storage, or full: the page opens on its outlines next time
  }
};
