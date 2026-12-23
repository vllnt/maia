import assert from "node:assert/strict";
import test from "node:test";

import * as Effect from "effect/Effect";

import { classifyClientError, MaiaClientError } from "../../index.js";

import type * as ClientErrorModule from "./client-error.js";
import { invalidRequestError } from "./client-error.js";

/**
 * A second instance of the module, as when a bundled CLI hands its own SDK's
 * errors to a package that imports the installed SDK.
 */
const secondCopy = (await import(
  new URL("client-error.js?second-copy", import.meta.url).href
)) as typeof ClientErrorModule;

void test("an error from another copy of the SDK is still a MaiaClientError", () => {
  assert.notEqual(secondCopy.MaiaClientError, MaiaClientError);
  assert.ok(
    new secondCopy.MaiaClientError("saturated", "Full.") instanceof
      MaiaClientError,
  );
  assert.ok(
    new MaiaClientError("saturated", "Full.") instanceof
      secondCopy.MaiaClientError,
  );
  assert.equal(new Error("Full.") instanceof MaiaClientError, false);
  assert.equal(
    { code: "saturated", name: "MaiaClientError" } instanceof MaiaClientError,
    false,
  );
});

void test("classifies an error from another copy of the SDK by its code", () => {
  assert.deepEqual(
    classifyClientError(new secondCopy.MaiaClientError("saturated", "Full."), {
      mutation: true,
    }),
    { _tag: "MaiaError", code: "saturated", kind: "offline", retryable: true },
  );
  const refused = new secondCopy.MaiaClientError(
    "remote_error",
    "The Node refused.",
    { remoteError: { code: "role_denied", message: "No.", retryable: false } },
  );
  assert.deepEqual(classifyClientError(refused, { mutation: true }), {
    _tag: "MaiaError",
    code: "role_denied",
    kind: "denied",
    retryable: false,
  });
});

void test("an object on the prototype is still an instance", () => {
  const unbranded: unknown = Object.create(MaiaClientError.prototype);
  assert.ok(unbranded instanceof MaiaClientError);
});

void test("a subclass keeps its own instanceof", () => {
  class Narrower extends MaiaClientError {}
  assert.ok(new Narrower("saturated", "Full.") instanceof MaiaClientError);
  assert.ok(new Narrower("saturated", "Full.") instanceof Narrower);
  assert.equal(
    new MaiaClientError("saturated", "Full.") instanceof Narrower,
    false,
  );
});

void test("shows no reason from an error of an older SDK copy that lacks the synthetic mark", () => {
  const error = new secondCopy.MaiaClientError("saturated", "Full.", {
    remoteError: {
      code: "saturated",
      message: "Built by an old bridge.",
      retryable: false,
    },
  });
  Object.defineProperty(error, "synthetic", { value: undefined });
  assert.equal(
    classifyClientError(error, { mutation: true }).message,
    undefined,
  );
});

void test("an Effect program catches a MaiaClientError by its tag", () => {
  const caught = Effect.runSync(
    Effect.fail(new MaiaClientError("saturated", "Full.")).pipe(
      Effect.catchTag("MaiaClientError", (error) => Effect.succeed(error.code)),
    ),
  );
  assert.equal(caught, "saturated");
});

void test("an invalid request names the rule it broke and keeps no copy of the schema error", () => {
  const error = invalidRequestError(
    "The Maia request",
    new Error("Expected\n  a string"),
  );
  assert.equal(
    error.message,
    "The Maia request failed runtime validation: Expected a string.",
  );
  assert.equal(error.cause, undefined);
});
