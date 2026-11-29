# Changelog

All notable changes to this project are documented in this file.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project follows [Semantic Versioning](https://semver.org/).

## [2.0.0] - 2026-11-29

### Added

- `translateJson()` and `translateJsonFile()`: translate whole JSON objects (nested objects and arrays included), into one or several languages at once, with `skip` rules by key, dotted path or predicate.
- `translateMany()` for batches of strings.
- Variables via the `placeholders` option: listed `{name}` values are never translated and are filled in after translation. `true` or a RegExp keeps variables as written.
- Automatic batching, deduplication, an in-memory LRU cache and limited concurrency.
- Retries with exponential backoff on network errors, HTTP 429 and 5xx (respects `Retry-After`), plus a fallback endpoint.
- Custom `provider` option to plug in another translation backend.
- `TranslationError` with an HTTP `status` field.
- Options-object constructor: `new Utranslate({ from, to, timeout, retries, concurrency, maxChars, cache, placeholders, provider })`.
- Conditional `exports` with separate ESM and CommonJS typings.
- Test suite, CI on Node 18 / 20 / 22 / 24 and automated releases to npm (with provenance), GitHub Packages and GitHub Releases.

### Changed

- **Breaking:** internals split into modules and the public API reworked around the options object. The positional constructor `new Utranslate(from, to, timeout)` is still supported.
- **Breaking:** requires Node.js >= 18 (uses the built-in `fetch`).
- No runtime dependencies (removed the stray `fs` placeholder package).

## [1.1.0]

- Build and `exports` configuration fixes.

## [1.0.6] and earlier

- Initial releases: `translate()` and `translateFile()`.

[2.0.0]: https://github.com/IBO-Umbrel/utranslate/compare/v1.1.0...v2.0.0
[1.1.0]: https://github.com/IBO-Umbrel/utranslate/compare/v1.0.6...v1.1.0
[1.0.6]: https://github.com/IBO-Umbrel/utranslate/releases/tag/v1.0.6
