import { fetchWithRetry, RequestOptions, TranslationError } from "./http.js";

/** Translates one piece of text. Must preserve "\n" line breaks. */
export type Provider = (
    text: string,
    from: string,
    to: string,
    options: RequestOptions,
) => Promise<string>;

const GTX_URL = "https://translate.googleapis.com/translate_a/single";

/**
 * Primary provider: Google's JSON "gtx" endpoint. Uses POST so large batched
 * payloads aren't limited by URL length, and returns structured JSON (no HTML
 * scraping).
 */
export const gtxProvider: Provider = async (text, from, to, options) =>
{
    const url = `${GTX_URL}?client=gtx&dt=t&sl=${encodeURIComponent(from)}&tl=${encodeURIComponent(to)}`;
    const res = await fetchWithRetry(
        url,
        {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
            body: new URLSearchParams({ q: text }).toString(),
        },
        options,
    );

    const data = (await res.json()) as unknown;
    const segments = Array.isArray(data) ? data[0] : undefined;
    if (!Array.isArray(segments)) {
        // Empty input yields `null` segments.
        if (data && Array.isArray(data) && data[0] === null) return "";
        throw new TranslationError("Could not parse translation response");
    }

    let out = "";
    for (const seg of segments) {
        if (Array.isArray(seg) && typeof seg[0] === "string") out += seg[0];
    }
    return out;
};

const MOBILE_PATTERN = /class="(?:t0|result-container)">(.*?)</s;
const ENTITIES: Record<string, string> = { quot: '"', apos: "'", amp: "&", lt: "<", gt: ">" };
const ENTITY_RE = /&(?:#(\d+)|#x([0-9a-fA-F]+)|([a-zA-Z]+));/g;

export function htmlUnescape(s: string): string
{
    return s.replace(ENTITY_RE, (m, dec, hex, name) =>
        dec ? String.fromCodePoint(parseInt(dec, 10))
            : hex ? String.fromCodePoint(parseInt(hex, 16))
                : ENTITIES[name] ?? m,
    );
}

/** Fallback provider: the mobile HTML page (the original implementation). */
export const mobileProvider: Provider = async (text, from, to, options) =>
{
    const url = `https://translate.google.com/m?tl=${encodeURIComponent(to)}&sl=${encodeURIComponent(from)}&q=${encodeURIComponent(text)}`;
    const res = await fetchWithRetry(url, { headers: { "User-Agent": "Mozilla/5.0" } }, options);
    const match = (await res.text()).match(MOBILE_PATTERN);
    if (!match) throw new TranslationError("Could not parse translation response");
    return htmlUnescape(match[1]);
};

/**
 * Tries each provider in order, returning the first success. If all fail, the
 * primary provider's error is thrown (it is usually the most informative).
 */
export function withFallback(...providers: Provider[]): Provider
{
    return async (text, from, to, options) =>
    {
        let firstError: unknown;
        for (const provider of providers) {
            try {
                return await provider(text, from, to, options);
            } catch (err) {
                firstError ??= err;
            }
        }
        throw firstError;
    };
}
