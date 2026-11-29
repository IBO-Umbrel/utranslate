# UTranslate

[![npm version](https://img.shields.io/npm/v/utranslate.svg)](https://www.npmjs.com/package/utranslate)
[![CI](https://github.com/IBO-Umbrel/utranslate/actions/workflows/ci.yml/badge.svg)](https://github.com/IBO-Umbrel/utranslate/actions/workflows/ci.yml)
[![Release](https://github.com/IBO-Umbrel/utranslate/actions/workflows/release.yml/badge.svg)](https://github.com/IBO-Umbrel/utranslate/actions/workflows/release.yml)
[![license](https://img.shields.io/npm/l/utranslate.svg)](./LICENSE)

A lightweight, **dependency-free** Node.js translation utility, built in TypeScript. You can translate plain text, batches of strings, files, and **entire JSON objects** such as i18n/locale files.

## 🚀 Features

- Translate text into one or many languages
- **JSON translation**: `{ hello: "hello" }` → `{ hello: "salom" }`, nested objects and arrays included
- **Variables**: pass `placeholders: { username: "@example" }` and `{username}` is filled in after translation. It is never translated.
- Automatic batching: hundreds of strings go out in a handful of HTTP requests
- Deduplication, an in-memory LRU cache, and limited concurrency
- Retries with exponential backoff on network errors, HTTP 429 and 5xx (respects `Retry-After`)
- Primary JSON endpoint with automatic fallback to a second endpoint
- Ships both ESM and CommonJS, with full typings
- No runtime dependencies (Node.js ≥ 18)

## 📦 Installation

```bash
npm install utranslate
```

## Usage

```ts
import Utranslate from "utranslate";          // ESM
// const { Utranslate } = require("utranslate"); // CommonJS

const t = new Utranslate({ from: "en", to: "uz" });

await t.translate("Hello, world!");           // "Salom, dunyo!"
await t.translate("Hello", ["de", "fr"]);     // ["Hallo", "Bonjour"]
await t.translate("Hello", { to: "de", from: "en", timeout: 10_000 }); // options form
await t.translateMany(["Yes", "No"], "es");   // ["Sí", "No"]
await t.translateFile("./notes.txt", "de");
```

The positional constructor from earlier versions still works: `new Utranslate("en", "uz", 5000)`.

### JSON translation

```ts
const en = {
    hello: "hello",
    nav: { home: "Home", greet: "Hello, you have new messages" },
    items: ["Save", "Cancel"],
    id: "btn-primary",
    count: 3,
};

await t.translateJson(en, "uz");
// {
//   hello: "salom",
//   nav: { home: "Uy", greet: "Salom, sizda yangi xabarlar bor" },
//   items: ["Saqlash", "Bekor qilish"],
//   id: "...",          ← translated too, unless skipped (see below)
//   count: 3
// }
```

- Keys and non-string values (numbers, booleans, `null`) are kept as they are.
- The input object is never mutated; you get a new one back.
- Strings with no letters (`"42"`, `"---"`, `""`) are not sent to the service.
- Repeated strings are translated only once.

**Several languages at once.** Pass an array of targets and you get an object keyed by language:

```ts
const locales = await t.translateJson(en, ["uz", "tr", "de"]);
// { uz: {...}, tr: {...}, de: {...} }
```

**Skipping values.** Use key names, dotted paths (`*` matches any key or index), or a predicate:

```ts
await t.translateJson(en, "uz", { skip: ["id", "meta.slug", "items.*.sku"] });
await t.translateJson(en, "uz", { skip: (path, value) => value.startsWith("http") });
```

**Files.**

```ts
await t.translateJsonFile("./locales/en.json", "uz", { outputPath: "./locales/uz.json" });
```

### Variables

Variables are **off by default**: `{item}` is treated as ordinary text, so it can be translated (`"Delete {item}?"` → `"Удалить {элемент}?"`).

To use variables, pass their values in `placeholders`. Each listed variable is never translated and is replaced by its value in the result:

```ts
await t.translate("Hello {username}, you have {count} new messages", {
    to: "uz",
    placeholders: { username: "@example", count: 5 },
});
// "Salom @example, sizda 5 ta yangi xabar bor"

await t.translate("Welcome back, {username}!", {
    to: ["de", "ja", "ru"],
    placeholders: { username: "@example" },
});
// ["Willkommen zurück, @example!", "おかえりなさい、@example!", "С возвращением, @example!"]

await t.translateJson({ greet: "Hello {username}" }, "ru", { placeholders: { username: "@example" } });
// { greet: "Здравствуйте, @example" }
```

- `{username}`, `{{username}}` and `{ username }` all match the key `username`.
- Variables you don't list (e.g. `{item}` above) are translated like normal text.
- `placeholders` also works with `translateMany`, `translateFile` and `translateJsonFile`. You can set it once in the constructor, and a per-call value overrides it.

How it works:

1. Before a string is sent, each listed variable is swapped for an index token (`{0}`, `{1}`, …). The translator moves these tokens to the grammatically correct spot for the target language.
2. After translation, each token is replaced with its value.
3. If the service drops or alters a token, only the text between the variables is translated instead. A variable is therefore never translated.

Templates that differ only in their values are translated once and cached, so `"Hi {u}"` with `u: "a"` and then with `u: "b"` costs one request.

**Keeping variables as written.** If you want to keep the variables themselves instead of filling them in (e.g. for i18n files), use `true` or a RegExp:

```ts
await t.translate("Delete {item}?", { to: "ru", placeholders: true }); // "Удалить {item}?"
new Utranslate({ placeholders: true });              // every {…}, {{…}} and ICU {n, plural, …} block
new Utranslate({ placeholders: /%[sd]|:\w+/g });     // printf / Laravel style
```

## Options

```ts
new Utranslate({
    from: "auto",       // source language ("auto" detects it)
    to: "tr",           // default target language(s)
    timeout: 5000,      // timeout per request, in ms
    retries: 2,         // retries on network errors / 429 / 5xx
    concurrency: 4,     // max parallel HTTP requests per call
    maxChars: 5000,     // max characters per request (batch size)
    cache: 1000,        // LRU cache size; false turns it off
    placeholders: false, // variables off; { name: value }, true or a RegExp (see Variables)
    provider,           // optional custom backend (see below)
});
```

Each call can also override `from`, `timeout` and `placeholders`:

```ts
await t.translateJson(obj, "de", { from: "en", timeout: 10_000 });
```

### Custom provider

A provider is any `(text, from, to, { timeout, retries }) => Promise<string>` that keeps `\n` line breaks. You can use one to plug in another translation API, or to stub translations in tests:

```ts
const t = new Utranslate({ provider: async (text, from, to) => myApi.translate(text, from, to) });
```

### Errors

Failures throw a `TranslationError`. For HTTP errors its `status` field holds the response code.

```ts
import { TranslationError } from "utranslate";
```

## Notes

Translations come from Google Translate's public web endpoints. Very heavy use can be rate limited (HTTP 429). Batching, the cache and retries keep the number of requests low, but for production-scale workloads consider passing a `provider` that uses an official API.

## Releasing

Releases are automated with GitHub Actions. Pushing a `vX.Y.Z` tag that matches `package.json` runs the tests, publishes to [npm](https://www.npmjs.com/package/utranslate) (with provenance) and GitHub Packages, and creates a GitHub Release with the packed tarball and notes from [CHANGELOG.md](./CHANGELOG.md).

```bash
pnpm run release:patch   # or release:minor / release:major — bumps, commits, tags and pushes
```

One-time setup: configure npm Trusted Publishing for this repository (workflow `release.yml`), or add an `NPM_TOKEN` repository secret.

## License

This project is licensed under the MIT License.
