/** `fn` over `items`, at most `limit` at once, in order. */
export async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]!);
      }
    }),
  );
  return out;
}

/** A gate `limit` can be through at once, first come first served: the call waits for a place, and its answer gives the place back. */
export function gate(limit: number): () => Promise<() => void> {
  const waiting: (() => void)[] = [];
  let taken = 0;
  const give = () => {
    const next = waiting.shift();
    if (next) next();
    else taken--;
  };
  return async () => {
    if (taken >= limit) await new Promise<void>((go) => waiting.push(go));
    else taken++;
    return give;
  };
}
