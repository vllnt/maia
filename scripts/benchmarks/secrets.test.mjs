import assert from "node:assert/strict";
import { test } from "node:test";

import { StoryFailure } from "./onboarding-drive.mjs";
import {
  judgeFirstUse,
  refusedWith,
  storeMissing,
  toolReply,
} from "./secrets.mjs";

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

/** Whether the judge blocked a first use (an Error that is no StoryFailure). @param {unknown} error */
const blocked = (error) =>
  error instanceof Error && !(error instanceof StoryFailure);

/** A probe of the origin that answers as given and counts its calls. @param {boolean} answer */
const probe = (answer) => {
  const calls = { count: 0 };
  return {
    calls,
    reachable: () => {
      calls.count += 1;
      return Promise.resolve(answer);
    },
  };
};

void test("a first use that reached no origin fails while the origin is reachable, and blocks only when the runner cannot reach it either", async () => {
  const unreached = refusal("transport_failed", "connect refused");
  const reachable = probe(true);
  await assert.rejects(
    judgeFirstUse(unreached, reachable.reachable),
    (/** @type {unknown} */ error) =>
      error instanceof StoryFailure &&
      error.message.includes("the first use failed: transport_failed"),
  );
  assert.equal(reachable.calls.count, 1);
  await assert.rejects(
    judgeFirstUse(refusal("deadline_exceeded", "late"), probe(true).reachable),
    StoryFailure,
  );
  await assert.rejects(
    judgeFirstUse(unreached, probe(false).reachable),
    (/** @type {unknown} */ error) =>
      blocked(error) &&
      error instanceof Error &&
      error.message.includes("neither did the runner's own request"),
  );
});

void test("any other first use is judged without asking the origin: a status passes, a refusal or no status fails", async () => {
  const unasked = probe(false);
  await judgeFirstUse(
    { message: "", result: { status: 200 } },
    unasked.reachable,
  );
  await assert.rejects(
    judgeFirstUse(
      refusal("configuration_invalid", "This Node has no secret store."),
      unasked.reachable,
    ),
    StoryFailure,
  );
  await assert.rejects(
    judgeFirstUse({ message: "", result: {} }, unasked.reachable),
    /returned no status/u,
  );
  assert.equal(unasked.calls.count, 0);
});
