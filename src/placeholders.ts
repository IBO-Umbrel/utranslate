/**
 * Placeholder ("variable") support. Off by default.
 *
 * - `true`: every balanced `{…}` group (`{name}`, `{{count}}`, ICU
 *   `{n, plural, …}`) is protected and returned unchanged.
 * - `RegExp`: every match is protected and returned unchanged.
 * - `{ name: value }`: only the listed variables (`{name}`, `{{name}}`,
 *   `{ name }`) are protected, and they are replaced with `value` in the
 *   output. Variables that aren't listed are translated like normal text.
 *
 * Protected variables are swapped for index tokens `{0}`, `{1}`, … (which
 * translation services keep intact while moving them to the grammatically
 * right place) and swapped back afterwards. If the service mangles a token,
 * callers fall back to translating only the text *between* variables.
 */

export type PlaceholderValues = Record<string, string | number | boolean>;
export type PlaceholderOption = boolean | RegExp | PlaceholderValues;

export interface Masked
{
    masked: string;
    /** What each token `{i}` is replaced with in the output. */
    vars: string[];
}

/** [start, end, output] */
type Range = [number, number, string];

/** Balanced `{…}` groups (nesting-aware, so `{{x}}` and ICU blocks are one unit). */
function braceRanges(s: string): [number, number][]
{
    const ranges: [number, number][] = [];
    for (let i = 0; i < s.length; i++) {
        if (s[i] !== "{") continue;
        let depth = 0;
        let j = i;
        for (; j < s.length; j++) {
            if (s[j] === "{") depth++;
            else if (s[j] === "}" && --depth === 0) break;
        }
        if (j >= s.length) break; // unbalanced: treat the rest as text
        ranges.push([i, j + 1]);
        i = j;
    }
    return ranges;
}

function regexRanges(s: string, re: RegExp): Range[]
{
    const g = re.global ? re : new RegExp(re.source, re.flags + "g");
    g.lastIndex = 0;
    const ranges: Range[] = [];
    for (let m = g.exec(s); m; m = g.exec(s)) {
        if (m[0] === "") { g.lastIndex++; continue; }
        ranges.push([m.index, m.index + m[0].length, m[0]]);
    }
    return ranges;
}

/** Matches `{name}`, `{{name}}`, `{ name }`; captures the name. */
const NAMED = /^\{\{?\s*([^{}\s]+)\s*\}?\}$/;

function valueRanges(s: string, values: PlaceholderValues): Range[]
{
    const ranges: Range[] = [];
    for (const [start, end] of braceRanges(s)) {
        const name = NAMED.exec(s.slice(start, end))?.[1];
        if (name !== undefined && Object.prototype.hasOwnProperty.call(values, name)) {
            ranges.push([start, end, String(values[name])]);
        }
    }
    return ranges;
}

function findRanges(s: string, option: PlaceholderOption | undefined): Range[]
{
    if (!option) return [];
    if (option instanceof RegExp) return regexRanges(s, option);
    if (!s.includes("{")) return [];
    if (option === true) return braceRanges(s).map(([a, b]) => [a, b, s.slice(a, b)]);
    return valueRanges(s, option);
}

/** Replaces every protected variable with an index token `{i}`. */
export function mask(s: string, option: PlaceholderOption | undefined): Masked
{
    const ranges = findRanges(s, option);
    if (!ranges.length) return { masked: s, vars: [] };

    const vars: string[] = [];
    let masked = "";
    let last = 0;
    for (const [start, end, out] of ranges) {
        masked += s.slice(last, start) + `{${vars.length}}`;
        vars.push(out);
        last = end;
    }
    return { masked: masked + s.slice(last), vars };
}

const TOKEN = /\{\s*(\d+)\s*\}/g;

/**
 * Swaps index tokens back for their variables/values. Returns `null` unless
 * every token is present exactly once and no unknown tokens appeared.
 */
export function unmask(translated: string, vars: readonly string[]): string | null
{
    if (!vars.length) return translated;
    const seen = new Set<number>();
    let ok = true;
    const out = translated.replace(TOKEN, (_m, n: string) =>
    {
        const i = Number(n);
        if (i >= vars.length || seen.has(i)) ok = false;
        seen.add(i);
        return vars[i] ?? "";
    });
    return ok && seen.size === vars.length ? out : null;
}

/** Splits `s` into text parts and variables (`text` of a variable is its output value). */
export function split(s: string, option: PlaceholderOption | undefined): { text: string; isVar: boolean }[]
{
    const parts: { text: string; isVar: boolean }[] = [];
    let last = 0;
    for (const [start, end, out] of findRanges(s, option)) {
        if (start > last) parts.push({ text: s.slice(last, start), isVar: false });
        parts.push({ text: out, isVar: true });
        last = end;
    }
    if (last < s.length) parts.push({ text: s.slice(last), isVar: false });
    return parts;
}
