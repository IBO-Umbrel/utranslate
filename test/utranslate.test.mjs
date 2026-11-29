import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Utranslate, { TranslationError } from "../dist/esm/index.js";

const DICT = { hello: "salom", world: "dunyo", home: "uy", "good morning": "xayrli tong" };

/** Fake provider: per-line dictionary lookup (uppercases unknown words), records calls. */
function fakeProvider() {
    const calls = [];
    const provider = async (text, from, to) => {
        calls.push({ text, from, to });
        return text.split("\n").map((l) => DICT[l.toLowerCase()] ?? `${to}:${l}`).join("\n");
    };
    return { provider, calls };
}

test("translate(): single and multiple targets", async () => {
    const { provider } = fakeProvider();
    const t = new Utranslate({ from: "en", to: "uz", provider });
    assert.equal(await t.translate("hello"), "salom");
    assert.deepEqual(await t.translate("cat", ["de", "fr"]), ["de:cat", "fr:cat"]);
});

test("legacy positional constructor still works", async () => {
    const t = new Utranslate("en", "uz", 1234);
    assert.equal(t.sourceLanguage, "en");
    assert.equal(t.targetLanguage, "uz");
    assert.equal(t.timeout, 1234);
});

test("translateMany(): dedupes, batches into one request, preserves edge whitespace", async () => {
    const { provider, calls } = fakeProvider();
    const t = new Utranslate({ to: "uz", provider });
    const out = await t.translateMany(["hello", " world ", "hello", "42", "", "home"]);
    assert.deepEqual(out, ["salom", " dunyo ", "salom", "42", "", "uy"]);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].text, "hello\nworld\nhome");
});

test("translateMany(): uses the cache across calls", async () => {
    const { provider, calls } = fakeProvider();
    const t = new Utranslate({ to: "uz", provider });
    await t.translateMany(["hello"]);
    await t.translateMany(["hello"]);
    assert.equal(calls.length, 1);
    t.clearCache();
    await t.translateMany(["hello"]);
    assert.equal(calls.length, 2);
});

test("translateMany(): splits batches by maxChars and sends multi-line strings alone", async () => {
    const { provider, calls } = fakeProvider();
    const t = new Utranslate({ to: "uz", provider, maxChars: 13, cache: false });
    const out = await t.translateMany(["hello", "world", "good morning", "home\nhello"]);
    assert.deepEqual(out, ["salom", "dunyo", "xayrli tong", "uy\nsalom"]);
    assert.deepEqual(calls.map((c) => c.text).sort(), ["good morning", "hello\nworld", "home\nhello"].sort());
});

test("translateMany(): falls back to per-string requests if the batch line count changes", async () => {
    const calls = [];
    const provider = async (text) => {
        calls.push(text);
        return text.includes("\n") ? "merged" : `T(${text})`;
    };
    const t = new Utranslate({ to: "uz", provider });
    assert.deepEqual(await t.translateMany(["a", "b"]), ["T(a)", "T(b)"]);
    assert.equal(calls.length, 3);
});

test("translateJson(): translates nested values, keeps keys and non-strings, does not mutate", async () => {
    const { provider, calls } = fakeProvider();
    const t = new Utranslate({ to: "uz", provider });
    const input = {
        hello: "hello",
        nav: { home: "Home", items: ["world", "hello"] },
        count: 3,
        enabled: true,
        nothing: null,
    };
    const snapshot = structuredClone(input);
    const out = await t.translateJson(input);
    assert.deepEqual(out, {
        hello: "salom",
        nav: { home: "uy", items: ["dunyo", "salom"] },
        count: 3,
        enabled: true,
        nothing: null,
    });
    assert.deepEqual(input, snapshot);
    assert.equal(calls.length, 1);
});

test("translateJson(): skip by key, dotted path, wildcard, and predicate", async () => {
    const { provider } = fakeProvider();
    const t = new Utranslate({ to: "uz", provider });
    const input = { id: "hello", meta: { slug: "hello" }, items: [{ sku: "world", name: "world" }], url: "home" };
    assert.deepEqual(
        await t.translateJson(input, "uz", { skip: ["id", "meta.slug", "items.*.sku"] }),
        { id: "hello", meta: { slug: "hello" }, items: [{ sku: "world", name: "dunyo" }], url: "uy" },
    );
    assert.deepEqual(
        await t.translateJson(input, "uz", { skip: (path) => path[0] === "url" }),
        { id: "salom", meta: { slug: "salom" }, items: [{ sku: "dunyo", name: "dunyo" }], url: "home" },
    );
});

test("translateJson(): multiple targets return a map by language", async () => {
    const { provider } = fakeProvider();
    const t = new Utranslate({ provider });
    assert.deepEqual(await t.translateJson({ a: "cat" }, ["de", "fr"]), {
        de: { a: "de:cat" },
        fr: { a: "fr:cat" },
    });
});

test("translateJson(): rejects circular structures, allows shared references", async () => {
    const { provider } = fakeProvider();
    const t = new Utranslate({ to: "uz", provider });
    const shared = { x: "hello" };
    assert.deepEqual(await t.translateJson({ a: shared, b: shared }), { a: { x: "salom" }, b: { x: "salom" } });
    const circular = { a: "hello" };
    circular.self = circular;
    await assert.rejects(t.translateJson(circular), TypeError);
});

test("translateJsonFile(): reads, translates, writes output", async () => {
    const { provider } = fakeProvider();
    const t = new Utranslate({ to: "uz", provider });
    const dir = await mkdtemp(join(tmpdir(), "utranslate-"));
    const input = join(dir, "en.json");
    const output = join(dir, "uz.json");
    await writeFile(input, JSON.stringify({ greeting: "hello" }));
    const result = await t.translateJsonFile(input, "uz", { outputPath: output });
    assert.deepEqual(result, { greeting: "salom" });
    assert.deepEqual(JSON.parse(await readFile(output, "utf8")), { greeting: "salom" });
});

test("errors: too-long text and missing file throw TranslationError", async () => {
    const { provider } = fakeProvider();
    const t = new Utranslate({ to: "uz", provider, maxChars: 5 });
    await assert.rejects(t.translate("toolong"), TranslationError);
    await assert.rejects(t.translateFile("does/not/exist.txt"), TranslationError);
});

test("CommonJS build exposes the same API", async () => {
    const { createRequire } = await import("node:module");
    const require = createRequire(import.meta.url);
    const cjs = require("../dist/cjs/index.js");
    assert.equal(typeof cjs.default, "function");
    assert.equal(typeof cjs.Utranslate.prototype.translateJson, "function");
});

// ------------------------------------------------------------ variables

/** Mimics a translator that would happily translate variable names: uppercases every word. */
function upperProvider() {
    const calls = [];
    const provider = async (text) => {
        calls.push(text);
        return text.replace(/\p{L}+/gu, (w) => w.toUpperCase());
    };
    return { provider, calls };
}

test("variables: off by default, so {item} is translated like normal text", async () => {
    const { provider, calls } = upperProvider();
    const t = new Utranslate({ to: "uz", provider });
    assert.equal(await t.translate("Delete {item}?"), "DELETE {ITEM}?");
    assert.equal(calls[0], "Delete {item}?");
});

test("variables: translate(text, { placeholders }) fills in values, never translates them", async () => {
    const { provider, calls } = upperProvider();
    const t = new Utranslate({ to: "uz", provider });
    const out = await t.translate("Hello {username}, you have {{count}} new {item}", {
        to: "uz",
        placeholders: { username: "@example", count: 3 },
    });
    assert.equal(out, "HELLO @example, YOU HAVE 3 NEW {ITEM}");
    assert.equal(calls[0], "Hello {0}, you have {1} new {item}");
});

test("variables: values work with multiple targets, edge whitespace and variable-only strings", async () => {
    const { provider, calls } = upperProvider();
    const t = new Utranslate({ provider });
    assert.deepEqual(
        await t.translate("Hi {name}", { to: ["de", "fr"], placeholders: { name: "Ann" } }),
        ["HI Ann", "HI Ann"],
    );
    assert.equal(await t.translate("  { name }  ", { to: "uz", placeholders: { name: "Ann" } }), "  Ann  ");
    assert.equal(calls.length, 2);
});

test("variables: same template with different values is translated once", async () => {
    const { provider, calls } = upperProvider();
    const t = new Utranslate({ to: "uz", provider });
    assert.equal(await t.translate("Hi {u}", { placeholders: { u: "a" } }), "HI a");
    assert.equal(await t.translate("Hi {u}", { placeholders: { u: "b" } }), "HI b");
    assert.deepEqual(calls, ["Hi {0}"]);
});

test("variables: if the service mangles tokens, only text between variables is translated", async () => {
    const calls = [];
    const provider = async (text) => {
        calls.push(text);
        return text.replace(/\{(\d+)\}/g, "($1)").replace(/\p{L}+/gu, (w) => w.toUpperCase());
    };
    const t = new Utranslate({ to: "uz", provider });
    assert.equal(
        await t.translate("Delete {item} now?", { placeholders: { item: "file.txt" } }),
        "DELETE file.txt NOW?",
    );
    assert.deepEqual(calls, ["Delete {0} now?", "Delete\nnow?"]);
});

test("variables: values in translateJson and translateMany", async () => {
    const { provider } = upperProvider();
    const t = new Utranslate({ to: "uz", provider });
    assert.deepEqual(
        await t.translateJson(
            { greet: "Hello {user}", list: ["{count} items", "{user}"] },
            "uz",
            { placeholders: { user: "@bob", count: 2 } },
        ),
        { greet: "HELLO @bob", list: ["2 ITEMS", "@bob"] },
    );
    assert.deepEqual(
        await t.translateMany(["By {author}"], "uz", { placeholders: { author: "Ann" } }),
        ["BY Ann"],
    );
});

test("variables: true / RegExp keep matches exactly as written", async () => {
    const { provider } = upperProvider();
    const keep = new Utranslate({ to: "uz", provider, placeholders: true });
    assert.equal(
        await keep.translate("Hi {name}, {n, plural, one {# item} other {# items}}"),
        "HI {name}, {n, plural, one {# item} other {# items}}",
    );
    assert.equal(await keep.translate("oops { open"), "OOPS { OPEN");
    const re = new Utranslate({ to: "uz", provider, placeholders: /%[sd]|:\w+/g });
    assert.equal(await re.translate("Hi %s, see :link {x}"), "HI %s, SEE :link {X}");
    assert.equal(await re.translate("Hi %s", { placeholders: false }), "HI %S");
});

test("legacy positional translate() / translateFile() still work", async () => {
    const { provider } = upperProvider();
    const t = new Utranslate({ provider });
    assert.equal(await t.translate("hi", "uz", "en", 1000), "HI");
    await assert.rejects(t.translateFile("missing.txt", { to: "uz" }), TranslationError);
});
