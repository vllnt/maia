import assert from "node:assert/strict";
import test from "node:test";

import {
  applicationFile,
  messagesOf,
  reportsOf,
  testFile,
} from "../testing/fixture.mjs";

import { rawGlobals } from "./raw-globals.mjs";

void test("accepts Effect scheduling, injected functions and shadowed names", () => {
  const text = `import { Effect } from "effect";
export const wait = Effect.sleep("1 second");
export const make = (fetch: typeof globalThis.fetch) => fetch("https://example.test");
const setTimeout = (callback: () => void) => callback();
setTimeout(() => undefined);
export const options = { setTimeout: 1, fetch: undefined };
export const read = (client: { fetch: () => void }) => client.fetch();
type Handle = ReturnType<typeof setInterval>;
clearTimeout(undefined);
`;
  assert.deepEqual(reportsOf(rawGlobals, applicationFile(), text), []);
});

void test("rejects raw timers, microtasks and fetch, also through globalThis", () => {
  const text = `setTimeout(() => undefined, 10);
export const timer = setInterval(() => undefined, 10);
queueMicrotask(() => undefined);
export const response = fetch("https://example.test");
globalThis.setTimeout(() => undefined, 0);
window.fetch("https://example.test");
export const scheduler = { schedule: setTimeout };
`;
  assert.deepEqual(reportsOf(rawGlobals, applicationFile(), text), [
    "timer@1",
    "timer@2",
    "microtask@3",
    "fetch@4",
    "timer@5",
    "fetch@6",
    "timer@7",
  ]);
});

void test("tests are out of scope and messages name the replacement", () => {
  assert.deepEqual(
    reportsOf(rawGlobals, testFile(), "setTimeout(f, 1);\n"),
    [],
  );
  assert.match(
    messagesOf(rawGlobals, applicationFile(), "setTimeout(f, 1);\n")[0] ?? "",
    /^Replace setTimeout with Effect\.sleep, Effect\.timeout or a Schedule.+\(docs\/contributing\/effect\.mdx#timers-and-fetch\)\.$/u,
  );
});

void test("rejects timers imported from node:timers and globals outside a shadowing scope", () => {
  const text = `import { setTimeout as wait, setImmediate } from "node:timers";
const make = (fetch: () => void) => fetch();
fetch("global");
`;
  assert.deepEqual(reportsOf(rawGlobals, applicationFile(), text), [
    "timer@1",
    "fetch@3",
  ]);
});

void test("an import-equals binding shadows the global it names", () => {
  assert.deepEqual(
    reportsOf(
      rawGlobals,
      applicationFile(),
      'import fetch = require("./fetch");\nfetch();\n',
    ),
    [],
  );
});
