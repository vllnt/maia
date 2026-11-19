import assert from "node:assert/strict";
import test from "node:test";

import {
  applicationFile,
  messagesOf,
  reportsOf,
  testFile,
} from "../testing/fixture.mjs";

import { consoleOutput } from "./console-output.mjs";

void test("accepts Effect logging and a Console service named console", () => {
  const text = `import { Console, Effect } from "effect";
export const log = Effect.log("ready");
export const print = Console.log("ready");
export const write = (console: { readonly info: (line: string) => void }) => console.info("x");
`;
  assert.deepEqual(reportsOf(consoleOutput, applicationFile(), text), []);
});

void test("rejects the global console and node:console under any name", () => {
  const text = `console.log("a");
globalThis.console.error("b");
import output from "node:console";
output.info("c");
`;
  assert.deepEqual(reportsOf(consoleOutput, applicationFile(), text), [
    "console@1",
    "console@2",
    "console@4",
  ]);
});

void test("tests are out of scope and messages name the method", () => {
  assert.deepEqual(
    reportsOf(consoleOutput, testFile(), "console.log(1);\n"),
    [],
  );
  assert.match(
    messagesOf(consoleOutput, applicationFile(), "console.warn(1);\n")[0] ?? "",
    /^Replace console\.warn with Effect\.log.+\(docs\/contributing\/effect\.mdx#logging-and-output\)\.$/u,
  );
});

void test("rejects the console held or destructured, but not a parameter of that name", () => {
  const text = `const { log } = console;
export const sink = console;
export const write = (console: { info: (line: string) => void }) => console.info("x");
`;
  assert.deepEqual(reportsOf(consoleOutput, applicationFile(), text), [
    "consoleObject@1",
    "consoleObject@2",
  ]);
});
