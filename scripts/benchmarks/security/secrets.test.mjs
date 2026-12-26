import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";

import { cli, recordTime } from "../harness/measure-node.mjs";
import { isAnswer, StoryFailure } from "../onboarding/drive.mjs";

import {
  rethrownWithoutValues,
  storeMissing,
  toolReply,
  watchValues,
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

const scratch = mkdtempSync(join(tmpdir(), "maia-secrets-test-"));
test.after(() => {
  rmSync(scratch, { force: true, recursive: true });
});

/** A plainly fake value, as the runner makes one, and its encodings. */
const VALUE = `fake-loopback-${"0a".repeat(9)}`;
const HEX = Buffer.from(VALUE).toString("hex");
const BASE64 = Buffer.from(`Bearer ${VALUE}`).toString("base64");

/** Whether text holds the value whole, encoded, cut short or as part of its random digits. @param {string} text */
const holdsPart = (text) =>
  [VALUE, HEX, BASE64, VALUE.slice(0, 22), VALUE.slice(-10)].some((part) =>
    text.toLowerCase().includes(part.toLowerCase()),
  );

/** Failures of a run, whether each fails the story, and the reason it must give. @type {ReadonlyArray<readonly [unknown, boolean, string]>} */
const FAILED_RUNS = [
  [
    Object.assign(new StoryFailure("the set of loopback_token"), {
      code: "secret_preview_changed",
      step: "the set of loopback_token",
    }),
    true,
    "the set of loopback_token: secret_preview_changed",
  ],
  [
    new StoryFailure(`the set of loopback_token: maia exited 1: ${HEX}`),
    true,
    "the secrets run: unknown",
  ],
  [
    new Error(`refused ${VALUE.slice(0, 22)}`),
    false,
    "the secrets run: unknown",
  ],
  [
    Object.assign(new Error(`Unexpected token in JSON: "${BASE64}"`), {
      code: "ERR_PARSE",
      step: "the loopback use",
    }),
    false,
    "the loopback use: ERR_PARSE",
  ],
  [
    Object.assign(new Error("refused"), { code: VALUE.slice(-18) }),
    false,
    "the secrets run: unknown",
  ],
];

void test("a failure of the run names its step and a validated code alone, never the CLI's, the agent's or a parser's words, and stays a failure or a block", () => {
  FAILED_RUNS.forEach(([error, fails, message]) => {
    assert.throws(
      () => rethrownWithoutValues(error, [VALUE]),
      (thrown) =>
        thrown instanceof Error &&
        thrown instanceof StoryFailure === fails &&
        !holdsPart(thrown.message) &&
        thrown.message === message,
    );
  });
});

/**
 * A stand-in CLI that answers every call with a healthy reply and prints
 * `stderr` on standard error, exiting 0, as the fixture of a watched run.
 * @param {string} stderr
 */
const loudFixture = (stderr) => {
  const root = mkdtempSync(join(scratch, "watch-"));
  mkdirSync(root, { recursive: true });
  const program = join(root, "maia");
  writeFileSync(
    program,
    `#!/bin/sh\ncat > /dev/null\necho '{"ok":true,"result":{"command":"secret set","result":{"set":true}}}'\necho '${stderr}' >&2\n`,
    { mode: 0o700 },
  );
  return {
    bin: root,
    environment: { ["MAIA_BENCH_CLI"]: program, ["PATH"]: process.env.PATH },
    repository: root,
    root,
  };
};

void test("a watched run's CLI call fails the story when its error output, its arguments or its environment holds a value, and passes when none does", async () => {
  const quiet = loudFixture("warning: slow disk");
  watchValues({ fixture: quiet }, [VALUE]);
  assert.deepEqual(await cli(quiet, ["secret", "set", "--confirm-stdin"]), {
    set: true,
  });
  const loud = loudFixture(`warning: ${HEX}`);
  watchValues({ fixture: loud }, [VALUE]);
  await assert.rejects(
    cli(loud, ["secret", "set", "--confirm-stdin"]),
    (error) =>
      error instanceof StoryFailure &&
      error.message === "a CLI call of the run held a secret's value",
  );
  await assert.rejects(
    cli(quiet, ["secret", "set", VALUE]),
    (error) => error instanceof StoryFailure,
  );
  const leaky = {
    ...quiet,
    environment: { ...quiet.environment, ["LEAKED"]: VALUE },
  };
  watchValues({ fixture: leaky }, [VALUE]);
  await assert.rejects(
    cli(leaky, ["status"]),
    (error) => error instanceof StoryFailure,
  );
});

/**
 * A stand-in CLI whose `session attach` prints `stderr` on standard
 * error, then `before` and an answer record on standard output, and keeps
 * following, as the fixture of a watched run; with `answers` false, it
 * prints no answer and exits 1.
 * @param {string} stderr @param {string} [before] @param {boolean} [answers]
 */
const attachFixture = (stderr, before = "", answers = true) => {
  const root = mkdtempSync(join(scratch, "attach-"));
  const program = join(root, "maia");
  const answer = JSON.stringify({
    data: {
      records: [
        {
          item: { kind: "message", role: "assistant", text: "done" },
          recordedAt: "2026-12-19T00:00:00.000Z",
          type: "item.completed",
        },
      ],
    },
  });
  writeFileSync(
    program,
    `#!/bin/sh\necho '${stderr}' >&2\n${before === "" ? "" : `echo '${before}'\n`}${answers ? `echo '${answer}'\nexec sleep 30` : "exit 1"}\n`,
    { mode: 0o700 },
  );
  return {
    bin: root,
    environment: { ["MAIA_BENCH_CLI"]: program, ["PATH"]: process.env.PATH },
    repository: root,
    root,
  };
};

void test("a watched run's Session stream fails the story when either stream it printed holds a value, and passes when neither does", async () => {
  const quiet = attachFixture("warning: slow disk");
  watchValues({ fixture: quiet }, [VALUE]);
  assert.equal(
    await recordTime(quiet, "s1", isAnswer),
    Date.parse("2026-12-19T00:00:00.000Z"),
  );
  const loud = attachFixture(`leaked-on-stderr: ${VALUE}`);
  watchValues({ fixture: loud }, [VALUE]);
  await assert.rejects(
    recordTime(loud, "s1", isAnswer),
    (error) => error instanceof StoryFailure,
  );
  const noisy = attachFixture(
    "warning: slow disk",
    JSON.stringify({
      data: { records: [{ text: VALUE, type: "debug.event" }] },
    }),
  );
  watchValues({ fixture: noisy }, [VALUE]);
  await assert.rejects(
    recordTime(noisy, "s1", isAnswer),
    (error) => error instanceof StoryFailure,
  );
});

void test("a watched run's Session stream that ends before an answer still fails the story when it printed a value", async () => {
  const gone = attachFixture(`leaked-on-stderr: ${VALUE}`, "", false);
  watchValues({ fixture: gone }, [VALUE]);
  await assert.rejects(
    recordTime(gone, "s1", isAnswer),
    (error) => error instanceof StoryFailure,
  );
});

void test("a watched run's CLI call fails the story when its reply holds a value behind a JSON escape", async () => {
  const escaped = VALUE.replace(/a(?=(?:0a){8}$)/u, "\\u0061");
  const fixture = loudFixture("warning: slow disk");
  const reply = join(fixture.root, "reply.json");
  writeFileSync(
    reply,
    `{"ok":true,"result":{"command":"secret set","result":{"note":"${escaped}"}}}\n`,
  );
  writeFileSync(
    join(fixture.root, "maia"),
    `#!/bin/sh\ncat > /dev/null\ncat '${reply}'\n`,
    { mode: 0o700 },
  );
  watchValues({ fixture }, [VALUE]);
  await assert.rejects(
    cli(fixture, ["secret", "set", "--confirm-stdin"]),
    (error) => error instanceof StoryFailure,
  );
});

/** A value's random part with its second digit behind a JSON escape, inside a message that quotes JSON. */
const NESTED = `Called secret_http: {"body":"${VALUE.slice(0, -17)}\\u00${VALUE.codePointAt(VALUE.length - 17)?.toString(16) ?? ""}${VALUE.slice(-16)}"}`;
/** A value in base64, wrapped inside its random part's encoding. */
const WRAPPED = (() => {
  const text = Buffer.from(`Bearer ${VALUE}`).toString("base64");
  return `${text.slice(0, 34)}\n${text.slice(34)}`;
})();

void test("a watched run's CLI call fails the story when its reply holds a value behind a nested JSON escape or a JSON-escaped line break", async () => {
  await Promise.all(
    [NESTED, WRAPPED].map(async (note, index) => {
      const fixture = loudFixture("warning: slow disk");
      const reply = join(fixture.root, `reply-${String(index)}.json`);
      writeFileSync(
        reply,
        `${JSON.stringify({ ok: true, result: { command: "secret set", result: { note } } })}\n`,
      );
      writeFileSync(
        join(fixture.root, "maia"),
        `#!/bin/sh\ncat > /dev/null\ncat '${reply}'\n`,
        { mode: 0o700 },
      );
      watchValues({ fixture }, [VALUE]);
      await assert.rejects(
        cli(fixture, ["secret", "set", "--confirm-stdin"]),
        (error) => error instanceof StoryFailure,
      );
    }),
  );
});

/** A value's random part split over two adjacent messages of a reply, beside its normal result. */
const SPLIT_REPLY = {
  ok: true,
  result: {
    command: "secret set",
    messages: [{ text: VALUE.slice(0, -10) }, { text: VALUE.slice(-10) }],
    result: { set: true },
  },
};

void test("a watched run's CLI call fails the story when its reply splits a value over adjacent fields", async () => {
  const fixture = loudFixture("warning: slow disk");
  const reply = join(fixture.root, "split.json");
  writeFileSync(reply, `${JSON.stringify(SPLIT_REPLY)}\n`);
  writeFileSync(
    join(fixture.root, "maia"),
    `#!/bin/sh\ncat > /dev/null\ncat '${reply}'\n`,
    { mode: 0o700 },
  );
  watchValues({ fixture }, [VALUE]);
  await assert.rejects(
    cli(fixture, ["secret", "set", "--confirm-stdin"]),
    (error) => error instanceof StoryFailure,
  );
});

void test("a watched run's Session stream fails the story when its records split a value over adjacent fields", async () => {
  const stream = attachFixture(
    "warning: slow disk",
    JSON.stringify({
      data: {
        records: [
          { text: VALUE.slice(0, -10), type: "debug.event" },
          { text: VALUE.slice(-10), type: "debug.event" },
        ],
      },
    }),
  );
  watchValues({ fixture: stream }, [VALUE]);
  await assert.rejects(
    recordTime(stream, "s1", isAnswer),
    (error) => error instanceof StoryFailure,
  );
});

/** Two JSON lines that split a value, each built by `line` from one part. @param {(part: string) => unknown} line */
const splitLines = (line) =>
  [VALUE.slice(0, -10), VALUE.slice(-10)]
    .map((part) => JSON.stringify(line(part)))
    .join("\n");

/** Fails unless a watched attach that prints `before` fails the story. @param {string} before */
const failsWhenPrinted = async (before) => {
  const stream = attachFixture("warning: slow disk", before);
  watchValues({ fixture: stream }, [VALUE]);
  await assert.rejects(
    recordTime(stream, "s1", isAnswer),
    (error) => error instanceof StoryFailure,
  );
};

void test("a watched run's Session stream fails the story when two consecutive frames split a value", () =>
  failsWhenPrinted(
    splitLines((delta) => ({
      data: { records: [{ delta, itemId: "item_1", type: "item.delta" }] },
      kind: "records",
    })),
  ));

void test("a watched run's Session stream fails the story when two consecutive JSON lines split a value", () =>
  failsWhenPrinted(splitLines((text) => ({ text, type: "debug.event" }))));

void test("a watched run's Session stream fails the story when two consecutive JSON string lines split a value", () =>
  failsWhenPrinted(splitLines((part) => part)));
