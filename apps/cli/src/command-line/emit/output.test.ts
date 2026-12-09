import assert from "node:assert/strict";
import test from "node:test";

import type { ProtocolError } from "@maiaos/sdk";

import { type CliIo, exitCodeOf, reportError, writeSuccess } from "./output.js";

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

/** Clear screen, a C1 control sequence introducer, NEXT LINE, a right-to-left override and a line separator. */
const HOSTILE = [
  "bridge said ",
  String.fromCodePoint(27),
  "[2J",
  String.fromCodePoint(155),
  "31m",
  String.fromCodePoint(133),
  String.fromCodePoint(8238),
  "evil",
  String.fromCodePoint(8232),
  "done",
].join("");

/** Any control, format or separator character, apart from the line breaks the CLI writes itself. */
const holdsControl = (text: string): boolean =>
  /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(text.replaceAll("\n", ""));

void test("a person never reads a terminal control in a protocol error's message", () => {
  const capture = createIo();
  reportError(
    { ...invalid, message: HOSTILE },
    { io: capture.io, json: false },
  );
  const printed = capture.stderr.join("");
  assert.equal(holdsControl(printed), false);
  assert.match(
    printed,
    /^maia: bridge said .\[2J.31m..evil.done\nRun 'maia --help' for usage\.\n$/u,
  );
});

void test("a JSON error and a JSON result escape every terminal control and decode to the same value", () => {
  const capture = createIo();
  const error = { ...invalid, message: HOSTILE };
  reportError(error, { io: capture.io, json: true });
  writeSuccess(
    { command: "remote.probe", text: HOSTILE },
    { io: capture.io, json: true },
    () => "",
  );
  assert.equal(
    holdsControl([...capture.stderr, ...capture.stdout].join("")),
    false,
  );
  assert.deepEqual(JSON.parse(capture.stderr.join("")), { error, ok: false });
  assert.deepEqual(JSON.parse(capture.stdout.join("")), {
    ok: true,
    result: { command: "remote.probe", text: HOSTILE },
  });
});

void test("keeps the root pointer when no command is known", () => {
  const capture = createIo();
  assert.equal(reportError(invalid, { io: capture.io, json: false }), 64);
  assert.match(capture.stderr.join(""), /Run 'maia --help' for usage\./u);
});

/**
 * Every code `exitCodeOf` names, with `retryable: false`, so a code that
 * leaves its set falls through to 70 (or 75 for a temporary code) and fails
 * here; the last two rows are the fallback for a code no set names.
 */
const EXIT_CODES: readonly (readonly [ProtocolError["code"], number])[] = [
  ["command_not_implemented", 64],
  ["invalid_argument", 64],
  ["node_ambiguous", 64],
  ["turn_attachment_refused", 64],
  ["resource_not_found", 66],
  ["port_lease_not_found", 66],
  ["authentication_failed", 77],
  ["authorization_failed", 77],
  ["context_override_forbidden", 77],
  ["role_denied", 77],
  ["session_command_refused", 77],
  ["session_message_cross_project", 77],
  ["session_spawn_wider", 77],
  ["terminal_program_not_admitted", 77],
  ["node_context_unavailable", 69],
  ["node_unavailable", 69],
  ["platform_unsupported", 69],
  ["protocol_incompatible", 69],
  ["terminal_containment_unsupported", 69],
  ["host_bubblewrap_missing", 69],
  ["host_read_denial_in_tmp", 69],
  ["host_socat_missing", 69],
  ["host_user_namespaces_restricted", 69],
  ["deadline_exceeded", 74],
  ["outcome_unknown", 76],
  ["guard_leases_per_session_exceeded", 75],
  ["guard_live_children_exceeded", 75],
  ["guard_messages_per_minute_exceeded", 75],
  ["held", 75],
  ["saturated", 75],
  ["spawn_concurrency_exceeded", 75],
  ["guard_depth_exceeded", 70],
  ["spawn_depth_exceeded", 70],
  ["spawn_fan_out_exceeded", 70],
  ["storage_failed", 70],
];

EXIT_CODES.forEach(([code, exit]) => {
  void test(`exits ${String(exit)} for ${code} that is not retryable`, () => {
    assert.equal(
      exitCodeOf({ code, message: "bounded", retryable: false }),
      exit,
    );
  });
});

void test("exits 75 for a retryable code that no set names", () => {
  assert.equal(
    exitCodeOf({ code: "storage_failed", message: "bounded", retryable: true }),
    75,
  );
});

void test("exits 77 when the Node's Terminal policy does not list a program", () => {
  const capture = createIo();
  assert.equal(
    reportError(
      {
        code: "terminal_program_not_admitted",
        message: "vim is not a listed Terminal program; listed: claude, codex.",
        retryable: false,
      },
      { io: capture.io, json: false },
    ),
    77,
  );
});
