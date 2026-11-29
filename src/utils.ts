/** Runs `fn` over `items` with at most `limit` in flight; preserves order. */
export async function mapWithConcurrency<T, R>(
    items: readonly T[],
    limit: number,
    fn: (item: T, index: number) => Promise<R>,
): Promise<R[]>
{
    const results = new Array<R>(items.length);
    let next = 0;
    const worker = async () =>
    {
        while (next < items.length) {
            const i = next++;
            results[i] = await fn(items[i], i);
        }
    };
    const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker);
    await Promise.all(workers);
    return results;
}

/** Minimal LRU cache built on Map insertion order. */
export class LruCache<V>
{
    private map = new Map<string, V>();

    constructor(private readonly max: number) {}

    get(key: string): V | undefined
    {
        const v = this.map.get(key);
        if (v !== undefined) {
            this.map.delete(key);
            this.map.set(key, v);
        }
        return v;
    }

    set(key: string, value: V): void
    {
        if (this.max <= 0) return;
        this.map.delete(key);
        this.map.set(key, value);
        if (this.map.size > this.max) {
            this.map.delete(this.map.keys().next().value as string);
        }
    }

    clear(): void
    {
        this.map.clear();
    }

    get size(): number
    {
        return this.map.size;
    }
}
