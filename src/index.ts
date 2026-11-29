import { readFile, writeFile } from "fs/promises";
import { TranslationError } from "./http.js";
import { gtxProvider, mobileProvider, Provider, withFallback } from "./providers.js";
import { JsonPath, mapStrings, SkipFn, toSkipFn, walkStrings } from "./json.js";
import { LruCache, mapWithConcurrency } from "./utils.js";
import { mask, Masked, PlaceholderOption, PlaceholderValues, split, unmask } from "./placeholders.js";

export interface UtranslateOptions
{
    /** Source language code, or "auto" to detect. Default: "auto". */
    from?: string;
    /** Default target language(s). Default: "tr". */
    to?: string | string[];
    /** Per-request timeout in ms. Default: 5000. */
    timeout?: number;
    /** Retries on network errors / HTTP 429 / 5xx (exponential backoff). Default: 2. */
    retries?: number;
    /** Max concurrent HTTP requests per call. Default: 4. */
    concurrency?: number;
    /** Max characters per request (batches are packed up to this size). Default: 5000. */
    maxChars?: number;
    /** Number of translations to keep in an in-memory LRU cache. `false`/0 disables. Default: 1000. */
    cache?: number | false;
    /**
     * Variable handling. Default `false`: `{item}` is translated like any text.
     * - `{ username: "@example" }`: `{username}` is never translated and is
     *   replaced with `"@example"` in the result (usually passed per call).
     * - `true`: every `{…}` group is kept exactly as written.
     * - `RegExp`: every match is kept exactly as written (e.g. `/%[sd]|:\w+/g`).
     */
    placeholders?: PlaceholderOption;
    /** Custom translation backend (e.g. for tests or another service). */
    provider?: Provider;
}

export interface CallOptions
{
    from?: string;
    timeout?: number;
    /**
     * Variables for this call, e.g. `{ username: "@example" }`: `{username}`
     * is not translated and is replaced with `"@example"`. Overrides the
     * instance setting.
     */
    placeholders?: PlaceholderOption;
}

export interface TranslateOptions extends CallOptions
{
    /** Target language(s); defaults to the instance's `to`. */
    to?: string | string[];
}

export interface JsonOptions extends CallOptions
{
    /**
     * Strings to leave untranslated: key names (`"id"`), dotted paths
     * (`"meta.slug"`, `"items.*.sku"`), or a predicate `(path, value) => boolean`.
     */
    skip?: string[] | SkipFn;
}

const HAS_LETTER = /\p{L}/u;
const EDGE_WHITESPACE = /^(\s*)([\s\S]*?)(\s*)$/;

class Utranslate
{
    sourceLanguage: string;
    targetLanguage: string | string[];
    timeout: number;
    retries: number;
    concurrency: number;
    maxChars: number;
    placeholders: PlaceholderOption;

    private readonly provider: Provider;
    private readonly cache: LruCache<string>;

    constructor(options?: UtranslateOptions);
    constructor(sourceLanguage?: string, targetLanguage?: string | string[], timeout?: number);
    constructor(
        optionsOrSource: UtranslateOptions | string = {},
        targetLanguage?: string | string[],
        timeout?: number,
    ) {
        const o: UtranslateOptions = typeof optionsOrSource === "string"
            ? { from: optionsOrSource, to: targetLanguage, timeout }
            : optionsOrSource;

        this.sourceLanguage = o.from ?? "auto";
        this.targetLanguage = o.to ?? "tr";
        this.timeout = o.timeout ?? 5000;
        this.retries = o.retries ?? 2;
        this.concurrency = o.concurrency ?? 4;
        this.maxChars = o.maxChars ?? 5000;
        this.placeholders = o.placeholders ?? false;
        this.provider = o.provider ?? withFallback(gtxProvider, mobileProvider);
        this.cache = new LruCache(o.cache === false ? 0 : o.cache ?? 1000);
    }

    /** Clears the in-memory translation cache. */
    clearCache(): void
    {
        this.cache.clear();
    }

    // ---------------------------------------------------------------- text

    /**
     * Translates a single string. Pass an array of targets to get one result per language.
     *
     * @example
     * await t.translate("Hello {username}!", { to: "uz", placeholders: { username: "@example" } });
     * // → "Salom @example!"
     */
    translate(text: string, options: TranslateOptions & { to: string[] }): Promise<string[]>;
    translate(text: string, options: TranslateOptions & { to: string }): Promise<string>;
    translate(text: string, options: TranslateOptions): Promise<string | string[]>;
    translate(text: string, targetLanguage: string[], sourceLanguage?: string, timeout?: number): Promise<string[]>;
    translate(text: string, targetLanguage: string, sourceLanguage?: string, timeout?: number): Promise<string>;
    translate(text: string, targetLanguage?: string | string[], sourceLanguage?: string, timeout?: number): Promise<string | string[]>;
    async translate(
        text: string,
        targetOrOptions?: string | string[] | TranslateOptions,
        sourceLanguage?: string,
        timeout?: number,
    ): Promise<string | string[]> {
        const { to, ...opts }: TranslateOptions = isOptions(targetOrOptions)
            ? targetOrOptions
            : { to: targetOrOptions, from: sourceLanguage, timeout };
        if (text.length > this.maxChars) {
            throw new TranslationError(
                `Text is too long: at most ${this.maxChars} characters can be translated at once (${text.length} given).`,
            );
        }
        const tgt = to ?? this.targetLanguage;
        if (Array.isArray(tgt)) {
            return Promise.all(tgt.map(async (t) => (await this.translateMany([text], t, opts))[0]));
        }
        return (await this.translateMany([text], tgt, opts))[0];
    }

    /**
     * Translates many strings to one language. Duplicates are translated once,
     * cached results are reused, and short strings are packed into batched
     * requests — so 500 strings typically costs only a handful of HTTP calls.
     */
    async translateMany(
        texts: readonly string[],
        targetLanguage?: string,
        options: CallOptions = {},
    ): Promise<string[]> {
        const to = targetLanguage ?? this.defaultTarget();
        const from = options.from ?? this.sourceLanguage;
        const req = { timeout: options.timeout ?? this.timeout, retries: this.retries };
        const keyOf = (s: string) => `${from}\u0000${to}\u0000${s}`;

        const placeholders = options.placeholders ?? this.placeholders;

        // Normalise: keep edge whitespace aside, mask {variables}, skip
        // strings with nothing translatable. Work is keyed by the *masked*
        // text, so "Hi {a}" and "Hi {b}" share one translation.
        const results = new Map<string, string>();
        const prepared = new Map<string, Masked>();
        const pending = new Set<string>();
        const translated = new Map<string, string>();
        for (const text of texts) {
            if (results.has(text) || prepared.has(text)) continue;
            const m = mask(text.trim(), placeholders);
            if (!HAS_LETTER.test(m.masked)) {
                // Nothing to translate, but still fill in any variable values.
                results.set(text, m.vars.length ? restoreEdges(text, unmask(m.masked, m.vars)!) : text);
                continue;
            }
            prepared.set(text, m);
            const cached = this.cache.get(keyOf(m.masked));
            if (cached !== undefined) translated.set(m.masked, cached);
            else pending.add(m.masked);
        }

        // Pack single-line strings into newline-joined batches; multi-line or
        // oversized strings go alone.
        const batches: string[][] = [];
        let current: string[] = [];
        let size = 0;
        for (const core of pending) {
            if (core.length > this.maxChars) {
                throw new TranslationError(
                    `Text is too long: at most ${this.maxChars} characters can be translated at once (${core.length} given).`,
                );
            }
            if (/[\r\n]/.test(core)) {
                batches.push([core]);
                continue;
            }
            if (size + core.length + 1 > this.maxChars && current.length) {
                batches.push(current);
                current = [];
                size = 0;
            }
            current.push(core);
            size += core.length + 1;
        }
        if (current.length) batches.push(current);

        const runOne = async (s: string) => translated.set(s, await this.provider(s, from, to, req));

        await mapWithConcurrency(batches, this.concurrency, async (batch) =>
        {
            if (batch.length === 1) return void (await runOne(batch[0]));
            const lines = (await this.provider(batch.join("\n"), from, to, req)).split("\n");
            if (lines.length === batch.length) {
                batch.forEach((s, i) => translated.set(s, lines[i].trim()));
            } else {
                // The service merged/split lines; fall back to one request per string.
                await mapWithConcurrency(batch, this.concurrency, runOne);
            }
        });

        for (const masked of pending) this.cache.set(keyOf(masked), translated.get(masked)!);

        // Restore variables. If the service mangled a token, translate only
        // the text between the variables so they are guaranteed untouched.
        const broken: string[] = [];
        for (const [text, m] of prepared) {
            const out = unmask(translated.get(m.masked) ?? m.masked, m.vars);
            if (out === null) broken.push(text);
            else results.set(text, restoreEdges(text, out));
        }
        if (broken.length) {
            const partsOf = broken.map((text) => split(text, placeholders));
            const segments = partsOf.flatMap((parts) => parts.filter((p) => !p.isVar).map((p) => p.text));
            const done = await this.translateMany(segments, to, { ...options, placeholders: false });
            let k = 0;
            broken.forEach((text, i) =>
                results.set(text, partsOf[i].map((p) => (p.isVar ? p.text : done[k++])).join("")),
            );
        }

        return texts.map((text) => results.get(text)!);
    }

    /** Reads a UTF-8 text file and translates its contents. */
    translateFile(filePath: string, options: TranslateOptions & { to: string[] }): Promise<string[]>;
    translateFile(filePath: string, options: TranslateOptions & { to: string }): Promise<string>;
    translateFile(filePath: string, options: TranslateOptions): Promise<string | string[]>;
    translateFile(filePath: string, targetLanguage: string[], sourceLanguage?: string, timeout?: number): Promise<string[]>;
    translateFile(filePath: string, targetLanguage: string, sourceLanguage?: string, timeout?: number): Promise<string>;
    translateFile(filePath: string, targetLanguage?: string | string[], sourceLanguage?: string, timeout?: number): Promise<string | string[]>;
    async translateFile(
        filePath: string,
        targetOrOptions?: string | string[] | TranslateOptions,
        sourceLanguage?: string,
        timeout?: number,
    ): Promise<string | string[]> {
        const text = await readText(filePath);
        const options: TranslateOptions = isOptions(targetOrOptions)
            ? targetOrOptions
            : { to: targetOrOptions, from: sourceLanguage, timeout };
        return this.translate(text, options);
    }

    // ---------------------------------------------------------------- JSON

    /**
     * Translates every string value in a JSON-like object/array (keys and
     * non-string values are kept). Returns a new object; the input is not
     * mutated. With an array of targets, returns `{ [lang]: translated }`.
     *
     * @example
     * await t.translateJson({ hello: "hello", nav: { home: "Home" } }, "uz");
     * // → { hello: "salom", nav: { home: "Uy" } }
     */
    translateJson<T>(json: T, targetLanguage: string[], options?: JsonOptions): Promise<Record<string, T>>;
    translateJson<T>(json: T, targetLanguage?: string, options?: JsonOptions): Promise<T>;
    async translateJson<T>(
        json: T,
        targetLanguage?: string | string[],
        options: JsonOptions = {},
    ): Promise<T | Record<string, T>> {
        const tgt = targetLanguage ?? this.targetLanguage;
        const skip = toSkipFn(options.skip);
        const include = (path: JsonPath, value: string) => !skip?.(path, value);

        const strings: string[] = [];
        walkStrings(json, (path, value) =>
        {
            if (include(path, value)) strings.push(value);
        });

        const translateTo = async (lang: string): Promise<T> =>
        {
            const out = await this.translateMany(strings, lang, options);
            const lookup = new Map<string, string>();
            strings.forEach((s, i) => lookup.set(s, out[i]));
            return mapStrings(json, (path, value) =>
                include(path, value) ? lookup.get(value) ?? value : value,
            );
        };

        if (!Array.isArray(tgt)) return translateTo(tgt);

        const entries = await Promise.all(tgt.map(async (lang) => [lang, await translateTo(lang)] as const));
        return Object.fromEntries(entries);
    }

    /**
     * Reads a JSON file, translates its string values, and (optionally) writes
     * the result to `outputPath` (pretty-printed, 2 spaces). Returns the result.
     */
    async translateJsonFile<T = unknown>(
        inputPath: string,
        targetLanguage?: string,
        options: JsonOptions & { outputPath?: string; indent?: number } = {},
    ): Promise<T> {
        const raw = await readText(inputPath);
        let parsed: T;
        try {
            parsed = JSON.parse(raw);
        } catch (err) {
            throw new TranslationError(`Invalid JSON in ${inputPath}: ${(err as Error).message}`, { cause: err });
        }
        const result = await this.translateJson(parsed, targetLanguage, options);
        if (options.outputPath) {
            await writeFile(options.outputPath, JSON.stringify(result, null, options.indent ?? 2) + "\n", "utf8");
        }
        return result;
    }

    private defaultTarget(): string
    {
        const t = this.targetLanguage;
        if (!Array.isArray(t)) return t;
        if (t.length === 1) return t[0];
        throw new TranslationError("translateMany() needs a single target language; pass one explicitly.");
    }
}

function isOptions(v: unknown): v is TranslateOptions
{
    return typeof v === "object" && v !== null && !Array.isArray(v);
}

function restoreEdges(original: string, translatedCore: string): string
{
    const [, lead, , trail] = EDGE_WHITESPACE.exec(original)!;
    return lead + translatedCore + trail;
}

async function readText(filePath: string): Promise<string>
{
    try {
        return await readFile(filePath, "utf8");
    } catch (err) {
        throw new TranslationError(`Cannot read file "${filePath}": ${(err as Error).message}`, { cause: err });
    }
}

export default Utranslate;
export { Utranslate, TranslationError, gtxProvider, mobileProvider, withFallback };
export type { Provider, JsonPath, SkipFn, PlaceholderOption, PlaceholderValues };
