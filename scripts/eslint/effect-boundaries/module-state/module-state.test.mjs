import assert from "node:assert/strict";
import test from "node:test";

import {
  applicationFile,
  messagesOf,
  reportsOf,
  testFile,
} from "../testing/fixture.mjs";

import { moduleState } from "./module-state.mjs";

void test("accepts constants, ambient declarations and local mutable bindings", () => {
  const text = `export const limit = 4;
declare let injected: number;
export function count(items: ReadonlyArray<number>) {
  let total = 0;
  for (const item of items) total += item;
  return total;
}
`;
  assert.deepEqual(reportsOf(moduleState, applicationFile(), text), []);
});

void test("rejects every top-level let and var binding", () => {
  const text = `let sequence = 0;
export let shared: string | undefined;
var legacy = 1, other = 2;
let { a, b } = { a: 1, b: 2 };
`;
  assert.deepEqual(reportsOf(moduleState, applicationFile(), text), [
    "moduleLet@1",
    "moduleLet@2",
    "moduleLet@3",
    "moduleLet@3",
    "moduleLet@4",
  ]);
});

void test("tests are out of scope and messages name the binding", () => {
  assert.deepEqual(reportsOf(moduleState, testFile(), "let x = 1;\n"), []);
  assert.match(
    messagesOf(moduleState, applicationFile(), "let sequence = 0;\n")[0] ?? "",
    /^Move the mutable module binding sequence into a Ref .+\(docs\/contributing\/effect\.mdx#module-state\)\.$/u,
  );
});
