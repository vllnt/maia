import assert from "node:assert/strict";
import test from "node:test";

import * as Effect from "effect/Effect";

import { type CliIo, makeCli } from "../index.js";
import {
  absentNodeConnector,
  exactReference,
  NO_REMOTE_NODES,
  type ScriptedAnswer,
  scriptedCall,
  scriptedDependencies,
} from "../testing/scripted-node.js";

const at = "2026-11-28T10:00:00.000Z";
const attachment = {
  executor: "claude-code",
  nativeId: "0e1c9f7a-1b2c-4d5e-8f90-1234567890ab",
  writer: "external",
} as const;
const change = { commandId: "command_detach", sessionId: "session_1" } as const;
const confirmation = {
  ...change,
  inputDigest: "d".repeat(64),
  proof: "p".repeat(43),
  validUntil: "2026-11-28T10:00:30.000Z",
} as const;
const previewed = {
  ...confirmation,
  attachment,
  method: "session.detach.preview",
} as const;
const confirmed = {
  attachment,
  commandId: "command_detach",
  delivery: "new",
  method: "session.detach.confirm",
  receipt: {
    actorId: "actor_local_user",
    aggregateRevision: "2",
    commandId: "command_detach",
    createdAt: at,
    eventCursor: "9",
    method: "session.detach.confirm",
    receiptId: "receipt_detach",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: "session_1", type: "session" },
    updatedAt: at,
  },
  sessionId: "session_1",
} as const;
const DETACH = [
  "session",
  "detach",
  "session_1",
  "--command-id",
  "command_detach",
] as const;

const field = (value: unknown, name: string): unknown =>
  typeof value === "object" && value !== null
    ? Reflect.get(value, name)
    : undefined;

/** The CLI over one scripted Node that resolves each reference as given, answers the rest by method and records each request but the lookups; stdin is `input` as JSON. */
const fixture = (
  answers: ReadonlyMap<string, ScriptedAnswer>,
  input: unknown = previewed,
) => {
  const seen: unknown[] = [];
  const stdout: string[] = [];
  const stderr: string[] = [];
  const io: CliIo = {
    stderr: (text) => {
      stderr.push(text);
    },
    stdin: () => Effect.succeed(JSON.stringify(input)),
    stdout: (text) => {
      stdout.push(text);
    },
  };
  const call = scriptedCall(
    (payload) =>
      exactReference(payload) ??
      answers.get(String(field(payload, "method"))) ?? {
        error: {
          code: "command_not_implemented",
          message: "Not scripted.",
          retryable: false,
        },
        ok: false,
      },
    seen,
  );
  const cli = makeCli(
    scriptedDependencies(absentNodeConnector, { ...NO_REMOTE_NODES, call }),
  );
  return {
    requests: () =>
      seen.filter(
        (request) => field(request, "method") !== "reference.resolve",
      ),
    run: (argv: readonly string[]) => Effect.runPromise(cli(argv, "0.0.0", io)),
    stderr: () => stderr.join(""),
    stdout: () => stdout.join(""),
  };
};

const answers: ReadonlyMap<string, ScriptedAnswer> = new Map([
  ["session.detach.confirm", { ok: true, result: confirmed }],
  ["session.detach.preview", { ok: true, result: previewed }],
]);

void test("session detach --dry-run previews the claim it would release, and releases nothing", async () => {
  const output = fixture(answers);
  assert.equal(await output.run([...DETACH, "--dry-run"]), 0, output.stderr());
  assert.deepEqual(output.requests(), [
    { method: "session.detach.preview", parameters: change },
  ]);
  assert.match(
    output.stdout(),
    /^Releases: +claude-code 0e1c9f7a-1b2c-4d5e-8f90-1234567890ab \(another driver writes\)$/mu,
  );
  assert.match(output.stdout(), /^Native session: +left as it is$/mu);
  assert.equal(output.stdout().includes(confirmation.proof), false);
});

void test("session detach --yes confirms the preview it read under its own receipt", async () => {
  const output = fixture(answers);
  assert.equal(
    await output.run(["--json", ...DETACH, "--yes"]),
    0,
    output.stderr(),
  );
  assert.deepEqual(output.requests(), [
    { method: "session.detach.preview", parameters: change },
    { method: "session.detach.confirm", parameters: confirmation },
  ]);
  assert.deepEqual(JSON.parse(output.stdout()), {
    ok: true,
    result: { command: "session.detach.confirm", result: confirmed },
  });
});

void test("session detach --confirm-stdin confirms a piped preview without a second preview", async () => {
  const output = fixture(answers);
  assert.equal(
    await output.run(["session", "detach", "--confirm-stdin"]),
    0,
    output.stderr(),
  );
  assert.deepEqual(output.requests(), [
    { method: "session.detach.confirm", parameters: confirmation },
  ]);
  assert.match(output.stdout(), /^Receipt: +receipt_detach$/mu);
  assert.match(output.stdout(), /^Released: +claude-code /mu);
});

void test("session detach reports the Node's refusal of a running Session and confirms nothing", async () => {
  const output = fixture(
    new Map([
      ...answers,
      [
        "session.detach.preview",
        {
          error: {
            code: "storage_conflict",
            message:
              "Maia runs this Session; stop it with `maia session stop`, then detach.",
            retryable: true,
          },
          ok: false,
        },
      ],
    ]),
  );
  assert.equal(await output.run(["--json", ...DETACH, "--yes"]), 75);
  assert.match(output.stderr(), /Maia runs this Session/u);
  assert.equal(output.requests().length, 1);
});

void test("session detach refuses bad input before any request", async () => {
  const output = fixture(answers);
  const codes = await Promise.all(
    [
      ["session", "detach", "--yes"],
      [...DETACH, "extra", "--yes"],
      [...DETACH, "--confirm-stdin"],
      [...DETACH, "--dry-run", "--yes"],
      ["session", "detach", "session_1", "--expected-revision", "3", "--yes"],
    ].map((argv) => output.run(argv)),
  );
  assert.deepEqual(
    codes,
    codes.map(() => 64),
  );
  assert.deepEqual(output.requests(), []);
});
