import assert from "node:assert/strict";
import test from "node:test";

import {
  applicationFile,
  messagesOf,
  reportsOf,
  testFile,
} from "../testing/fixture.mjs";

import { promiseOrchestration } from "./promise-orchestration.mjs";

void test("accepts Effect orchestration and Promise types", () => {
  const text = `import { Effect } from "effect";
export const run = Effect.fn("run")(function* (value: number) {
  const [left, right] = yield* Effect.all([Effect.succeed(value), Effect.succeed(1)]);
  return left + right;
});
export type Pending = Promise<number>;
export const lifted = Effect.tryPromise(() => fetchFromVendor());
export const resolved = Promise.resolve(1);
`;
  assert.deepEqual(
    reportsOf(promiseOrchestration, applicationFile(), text),
    [],
  );
});

void test("rejects Promise construction, combinators, async functions and await", () => {
  const text = `export const wait = () => new Promise<void>((resolve) => resolve());
export const both = (a: Promise<1>, b: Promise<2>) => Promise.all([a, b]);
export const first = (a: Promise<1>) => Promise.race([a]);
export const settled = (a: Promise<1>) => Promise.allSettled([a]);
export const any = (a: Promise<1>) => Promise.any([a]);
export async function load(): Promise<number> { return await compute(); }
export const loadArrow = async () => 1;
export const object = { async method() { for await (const item of items()) use(item); } };
`;
  assert.deepEqual(reportsOf(promiseOrchestration, applicationFile(), text), [
    "newPromise@1",
    "combinator@2",
    "combinator@3",
    "combinator@4",
    "combinator@5",
    "asyncFunction@6",
    "await@6",
    "asyncFunction@7",
    "asyncFunction@8",
    "await@8",
  ]);
});

void test("covers .tsx, .mjs and nested scopes but not tests, testing support or declarations", () => {
  const text = "export const load = async () => 1;\n";
  assert.deepEqual(
    reportsOf(promiseOrchestration, applicationFile("ui/view.tsx"), text),
    ["asyncFunction@1"],
  );
  assert.deepEqual(
    reportsOf(promiseOrchestration, applicationFile("a/b/c.mjs"), text),
    ["asyncFunction@1"],
  );
  [
    testFile(),
    testFile("orders/reader.spec.ts"),
    testFile("orders/testing/fixture.ts"),
    applicationFile("orders/reader.d.ts"),
    "apps/site/lib/reader.ts",
  ].forEach((file) => {
    assert.deepEqual(reportsOf(promiseOrchestration, file, text), [], file);
  });
});

void test("messages name the Effect replacement and link the policy", () => {
  const [combinator] = messagesOf(
    promiseOrchestration,
    applicationFile(),
    "export const x = Promise.race([a]);\n",
  );
  assert.match(
    combinator ?? "",
    /^Replace Promise\.race with Effect\.all, Effect\.race or Effect\.raceAll.+\(docs\/effect\.md#promise-orchestration\)\.$/u,
  );
});

void test("rejects Promise.withResolvers and Promise.try", () => {
  const text = `export const pending = Promise.withResolvers<void>();
export const attempt = Promise.try(() => 1);
`;
  assert.deepEqual(reportsOf(promiseOrchestration, applicationFile(), text), [
    "promiseFactory@1",
    "promiseFactory@2",
  ]);
});
