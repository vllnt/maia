import assert from "node:assert/strict";
import test from "node:test";

import { type CliIo, reportError } from "./output.js";

const createIo = () => {
  const stderr: string[] = [];
  const stdout: string[] = [];
  const io: CliIo = {
    stderr: (text) => {
      stderr.push(text);
    },
    stdout: (text) => {
      stdout.push(text);
    },
  };
  return { io, stderr, stdout };
};

const invalid = {
  code: "invalid_argument",
  message: "The command takes 1 positional argument.",
  retryable: false,
} as const;
const hint = {
  hint: "Run 'maia session show --help' for details.",
  usage: ["maia session show <session-id>"],
} as const;

void test("adds a usage error's usage and hint beside the JSON error", () => {
  const capture = createIo();
  assert.equal(
    reportError(invalid, { io: capture.io, json: true, usage: hint }),
    64,
  );
  assert.deepEqual(JSON.parse(capture.stderr.join("")), {
    error: invalid,
    ok: false,
    ...hint,
  });
  assert.deepEqual(capture.stdout, []);
});

void test("prints a usage error's usage lines and hint for a person", () => {
  const capture = createIo();
  assert.equal(
    reportError(invalid, { io: capture.io, json: false, usage: hint }),
    64,
  );
  assert.equal(
    capture.stderr.join(""),
    "maia: The command takes 1 positional argument.\nUsage:\n  maia session show <session-id>\nRun 'maia session show --help' for details.\n",
  );
});

void test("keeps the root pointer when no command is known", () => {
  const capture = createIo();
  assert.equal(reportError(invalid, { io: capture.io, json: false }), 64);
  assert.match(capture.stderr.join(""), /Run 'maia --help' for usage\./u);
});
