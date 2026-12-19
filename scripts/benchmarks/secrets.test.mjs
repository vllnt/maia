import assert from "node:assert/strict";
import { test } from "node:test";

import { StoryFailure } from "./onboarding-drive.mjs";
import { rethrownWithoutValues, storeMissing, toolReply } from "./secrets.mjs";

/** The stand-in's reply to a tool the Node refused, as a published canary gave it. @param {string} tool @param {string} code */
const refused = (tool, code) =>
  `Called ${tool}: error: ${JSON.stringify({ error: { code, message: "refused", retryable: false } })}`;

void test("a tool's reply reads as its result, or as its error's code and message", () => {
  assert.deepEqual(
    toolReply(
      "secret_reference",
      'Called secret_reference: {"name":"fake_token","reference":"secretref_00"}',
    ),
    { message: "", result: { name: "fake_token", reference: "secretref_00" } },
  );
  assert.deepEqual(
    toolReply("secret_http", refused("secret_http", "secret_origin_refused")),
    { code: "secret_origin_refused", message: "refused" },
  );
  assert.equal(toolReply("secret_http", "kumquat").result, undefined);
  assert.equal(toolReply("secret_http", "kumquat").code, "not_called");
});

/** A refusal as the reply parser reads it. @param {string} code @param {string} message */
const refusal = (code, message) => ({ code, message });

/** Refusals that name a missing secret store, as the Node words them. */
const STORE_MISSING = [
  refusal(
    "configuration_invalid",
    "This Node has no secret store, so it cannot hold a secret set by name. Nothing was posted or stored.",
  ),
  refusal(
    "configuration_invalid",
    "This Node's secret store cannot hold a secret set by name: the owner-only files hold Connection keys alone.",
  ),
  refusal("command_not_implemented", "This Node has no secret store."),
];

/** Replies with a code or a message alike, which name no missing store. */
const NOT_STORE_MISSING = [
  refusal("configuration_invalid", "A header may not name the secret."),
  refusal("invalid_argument", "This Node has no secret store."),
  { message: "", result: {} },
];

void test("only a refusal that names a missing secret store reads as one", () => {
  STORE_MISSING.forEach((reply) => {
    assert.equal(storeMissing(reply), true, reply.message);
  });
  NOT_STORE_MISSING.forEach((reply) => {
    assert.equal(storeMissing(reply), false, reply.message);
  });
});

void test("a failure of the run names no value it sent, and stays a failure or a block", () => {
  const value = `fake-loopback-${"0a".repeat(9)}`;
  assert.throws(
    () => rethrownWithoutValues(new StoryFailure(`the set of ${value}`)),
    (error) =>
      error instanceof StoryFailure && error.message === "the set of [secret]",
  );
  assert.throws(
    () => rethrownWithoutValues(new Error(`refused ${value}.`)),
    (error) =>
      error instanceof Error &&
      !(error instanceof StoryFailure) &&
      error.message === "refused [secret].",
  );
});
