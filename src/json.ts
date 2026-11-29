export type JsonPath = ReadonlyArray<string | number>;

/** Return `true` to leave the string at `path` untranslated. */
export type SkipFn = (path: JsonPath, value: string) => boolean;

/**
 * Builds a skip predicate from a list of key names / dotted paths
 * (e.g. `["id", "meta.slug", "items.*.sku"]`) or a custom function.
 */
export function toSkipFn(skip: string[] | SkipFn | undefined): SkipFn | undefined
{
    if (!skip) return undefined;
    if (typeof skip === "function") return skip;
    if (skip.length === 0) return undefined;

    const keys = new Set<string>();
    const paths: string[][] = [];
    for (const s of skip) {
        if (s.includes(".")) paths.push(s.split("."));
        else keys.add(s);
    }

    return (path) =>
    {
        const last = path[path.length - 1];
        if (typeof last === "string" && keys.has(last)) return true;
        return paths.some((p) =>
            p.length === path.length &&
            p.every((seg, i) => seg === "*" || seg === String(path[i])),
        );
    };
}

/** Calls `visit` for every string leaf of `value` (objects and arrays, recursively). */
export function walkStrings(
    value: unknown,
    visit: (path: JsonPath, value: string) => void,
): void
{
    const seen = new WeakSet<object>();
    const path: (string | number)[] = [];

    const walk = (v: unknown) =>
    {
        if (typeof v === "string") {
            visit(path, v);
            return;
        }
        if (v === null || typeof v !== "object") return;
        if (seen.has(v)) throw new TypeError("Cannot translate a circular structure");
        seen.add(v);

        if (Array.isArray(v)) {
            for (let i = 0; i < v.length; i++) {
                path.push(i);
                walk(v[i]);
                path.pop();
            }
        } else {
            for (const key of Object.keys(v)) {
                path.push(key);
                walk((v as Record<string, unknown>)[key]);
                path.pop();
            }
        }
        seen.delete(v);
    };

    walk(value);
}

/**
 * Returns a deep copy of `value` with every string leaf replaced by
 * `replace(path, value)`. Non-string leaves are copied as-is; the input is
 * never mutated.
 */
export function mapStrings<T>(
    value: T,
    replace: (path: JsonPath, value: string) => string,
): T
{
    const path: (string | number)[] = [];

    const map = (v: unknown): unknown =>
    {
        if (typeof v === "string") return replace(path, v);
        if (v === null || typeof v !== "object") return v;

        if (Array.isArray(v)) {
            const out = new Array(v.length);
            for (let i = 0; i < v.length; i++) {
                path.push(i);
                out[i] = map(v[i]);
                path.pop();
            }
            return out;
        }

        const out: Record<string, unknown> = {};
        for (const key of Object.keys(v)) {
            path.push(key);
            out[key] = map((v as Record<string, unknown>)[key]);
            path.pop();
        }
        return out;
    };

    return map(value) as T;
}
