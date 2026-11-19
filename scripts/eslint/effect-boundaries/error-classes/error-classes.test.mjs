import assert from "node:assert/strict";
import test from "node:test";

import {
  applicationFile,
  messagesOf,
  reportsOf,
  testFile,
} from "../testing/fixture.mjs";

import { errorClasses } from "./error-classes.mjs";

void test("accepts tagged errors and other base classes", () => {
  const text = `import { Data, Schema } from "effect";
export class NotFound extends Data.TaggedError("NotFound")<{ readonly id: string }> {}
export class Invalid extends Schema.TaggedError<Invalid>()("Invalid", { reason: Schema.String }) {}
export class Store extends Map<string, number> {}
export class Plain {}
`;
  assert.deepEqual(reportsOf(errorClasses, applicationFile(), text), []);
});

void test("rejects classes and class expressions that extend a built-in error", () => {
  const text = `export class Failure extends Error {}
export class ParseFailure extends TypeError {}
export const Anonymous = class extends globalThis.RangeError {};
export const Named = class Inner extends AggregateError {};
`;
  assert.deepEqual(reportsOf(errorClasses, applicationFile(), text), [
    "errorClass@1",
    "errorClass@2",
    "errorClass@3",
    "errorClass@4",
  ]);
});

void test("tests are out of scope and messages name the class and its base", () => {
  assert.deepEqual(
    reportsOf(errorClasses, testFile(), "class Failure extends Error {}\n"),
    [],
  );
  assert.deepEqual(
    messagesOf(
      errorClasses,
      applicationFile(),
      "class Failure extends TypeError {}\n",
    ),
    [
      "Declare Failure with Data.TaggedError or Schema.TaggedError instead of extending TypeError, and fail with it through the Effect error channel (docs/contributing/effect.mdx#typed-errors).",
    ],
  );
});
