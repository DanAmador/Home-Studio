/**
 * What an edit would otherwise work out or read again, kept in memory under a key that says all it was made from (a file by its
 * stamp, `stampOf`), so a change asks for another key and nothing has to be told of it. The one asked for longest ago goes
 * first once they weigh more than `limit` together. What it answers is shared: never change it.
 */
export class Held<T> {
  private readonly kept = new Map<string, T>();
  private weight = 0;

  constructor(
    private readonly limit: number,
    private readonly weigh: (value: T) => number = () => 1,
  ) {}

  get(key: string): T | undefined {
    const value = this.kept.get(key);
    if (value === undefined) return undefined;
    this.kept.delete(key);
    this.kept.set(key, value);
    return value;
  }

  set(key: string, value: T): T {
    this.delete(key);
    this.kept.set(key, value);
    this.weight += this.weigh(value);
    for (const oldest of this.kept.keys()) {
      if (this.weight <= this.limit) break;
      this.delete(oldest);
    }
    return value;
  }

  delete(key: string): void {
    const value = this.kept.get(key);
    if (value === undefined) return;
    this.kept.delete(key);
    this.weight -= this.weigh(value);
  }
}
