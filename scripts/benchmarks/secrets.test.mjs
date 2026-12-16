import assert from "node:assert/strict";
import { test } from "node:test";

import { StoryFailure } from "./onboarding-drive.mjs";
import { refusedWith, toolReply } from "./secrets.mjs";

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

/** Replies a second use of a reference must not pass with, and the reason each fails it. @type {ReadonlyArray<readonly [string, RegExp]>} */
const NOT_THE_REUSE_CHECK = [
  [
    'Called secret_http: {"status":200}',
    /a second use of the same reference was sent/u,
  ],
  [
    refused("secret_http", "secret_origin_refused"),
    /refused with secret_origin_refused, not secret_reference_invalid/u,
  ],
  [
    refused("secret_http", "invalid_argument"),
    /refused with invalid_argument, not secret_reference_invalid/u,
  ],
  ["kumquat", /refused with not_called, not secret_reference_invalid/u],
];

/** Judges a reply as the second use of a reference. @param {string} reply */
const asReuse = (reply) => {
  refusedWith(
    toolReply("secret_http", reply),
    "secret_reference_invalid",
    "a second use of the same reference",
  );
};

void test("a step passes only when the Node refused it with the code of the check under test", () => {
  asReuse(refused("secret_http", "secret_reference_invalid"));
  NOT_THE_REUSE_CHECK.forEach(([reply, reason]) => {
    assert.throws(
      () => {
        asReuse(reply);
      },
      (/** @type {unknown} */ error) =>
        error instanceof StoryFailure && reason.test(error.message),
      reply,
    );
  });
});
