import assert from "node:assert/strict";
import test from "node:test";

import { Effect } from "effect";

import { type CliDependencies, type CliIo, makeCli } from "../index.js";
import type { CliNodeResult } from "../local-node/index.js";

import type { HoldResult } from "./output/index.js";

const at = "2026-10-01T00:00:00.000Z";
const later = "2026-10-01T00:05:00.000Z";
const holdId = `hold_${"a".repeat(32)}`;
const targets = [{ id: "project_01", kind: "project" }] as const;
const hold = {
  createdAt: at,
  id: holdId,
  reason: "Credential leak",
  revision: "1",
  running: "stop",
  schemaVersion: "maia.hold/v1",
  state: "active",
  targets,
  updatedAt: at,
} as const;
const placeInput = {
  commandId: "command_hold",
  reason: hold.reason,
  running: "stop",
  targets,
} as const;
const releaseInput = {
  commandId: "command_release",
  expectedRevision: "1",
  holdId,
} as const;
const confirmation = {
  inputDigest: `sha256:${"b".repeat(64)}`,
  proof: "p".repeat(43),
};
const issued = {
  ...confirmation,
  actorId: "actor_local_user",
  expiresAt: "2026-10-01T00:00:30.000Z",
  issuedAt: at,
};
const receipt = {
  actorId: issued.actorId,
  aggregateRevision: "1",
  commandId: placeInput.commandId,
  createdAt: at,
  eventCursor: "4",
  method: "hold.place.confirm",
  receiptId: "receipt_01",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: holdId, type: "hold" },
  updatedAt: at,
} as const;
const placed = {
  actorId: issued.actorId,
  commandId: placeInput.commandId,
  delivery: "new",
  hold,
  inputDigest: confirmation.inputDigest,
  method: "hold.place.confirm",
  receipt,
  stoppedSessionIds: ["session_01"],
} as const;
const released = {
  actorId: issued.actorId,
  commandId: releaseInput.commandId,
  delivery: "new",
  expectedRevision: "1",
  hold: { ...hold, revision: "2", state: "released", updatedAt: later },
  inputDigest: confirmation.inputDigest,
  method: "hold.release.confirm",
  receipt: {
    ...receipt,
    aggregateRevision: "2",
    commandId: releaseInput.commandId,
    createdAt: later,
    method: "hold.release.confirm",
    updatedAt: later,
  },
} as const;

const cases = [
  {
    action: [
      "list",
      "--state",
      "active",
      "--limit",
      "5",
      "--after",
      "cursor_1",
    ],
    input: { afterCursor: "cursor_1", limit: 5, state: "active" },
    operation: "listHolds",
    result: { items: [hold], method: "hold.list" },
  },
  {
    action: ["place", "--input-stdin", "--dry-run"],
    input: placeInput,
    operation: "previewHoldPlace",
    result: {
      ...placeInput,
      ...issued,
      holdId,
      method: "hold.place.preview",
      sessions: [
        { projectId: "project_01", sessionId: "session_01", state: "running" },
      ],
    },
  },
  {
    action: ["place", "--confirm-stdin"],
    input: { ...placeInput, ...confirmation },
    operation: "confirmHoldPlace",
    result: placed,
  },
  {
    action: ["release", "--input-stdin", "--dry-run"],
    input: releaseInput,
    operation: "previewHoldRelease",
    result: {
      ...releaseInput,
      ...issued,
      method: "hold.release.preview",
      targets,
    },
  },
  {
    action: ["release", "--confirm-stdin"],
    input: { ...releaseInput, ...confirmation },
    operation: "confirmHoldRelease",
    result: released,
  },
  {
    action: [
      "place",
      "--project",
      "project_01",
      "--reason",
      hold.reason,
      "--stop",
      "--command-id",
      placeInput.commandId,
      "--dry-run",
    ],
    input: placeInput,
    operation: "previewHoldPlace",
    result: {
      ...placeInput,
      ...issued,
      holdId,
      method: "hold.place.preview",
      sessions: [],
    },
  },
] as const;

const capture = (input: unknown) => {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const io: CliIo = {
    stderr: (text) => {
      stderr.push(text);
    },
    stdin: (request) =>
      Effect.sync(() => {
        assert.ok(
          [
            '{"label":"hold input","maxBytes":8192,"maxChunks":32}',
            '{"label":"preview","maxBytes":65536,"maxChunks":256}',
          ].includes(JSON.stringify(request)),
        );
        return JSON.stringify(input);
      }),
    stdout: (text) => {
      stdout.push(text);
    },
  };
  return { io, stderr, stdout };
};

const dependencies = (
  operation: string,
  run: (input: unknown) => Effect.Effect<CliNodeResult<HoldResult>>,
) => ({ [operation]: run }) as Partial<CliDependencies> as CliDependencies;

cases.forEach((entry) => {
  void test(`hold ${entry.action[0]} maps exactly one operation and preserves JSON`, () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const output = capture(entry.input);
        const calls: unknown[] = [];
        const cli = makeCli(
          dependencies(entry.operation, (input) =>
            Effect.sync(() => {
              calls.push(input);
              return { ok: true, value: entry.result };
            }),
          ),
        );
        assert.equal(
          yield* cli(["--json", "hold", ...entry.action], "0.0.0", output.io),
          0,
        );
        assert.deepEqual(calls, [entry.input]);
        assert.deepEqual(JSON.parse(output.stdout.join("")), {
          ok: true,
          result: { command: entry.result.method, result: entry.result },
        });
        assert.deepEqual(output.stderr, []);
      }),
    ));
});

(
  [
    ["place", cases[1], cases[2]],
    ["release", cases[3], cases[4]],
  ] as const
).forEach(([name, previewed, confirmed]) => {
  void test(`hold ${name} --yes previews, then confirms with the digest and proof that preview returned`, () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const output = capture(previewed.input);
        const calls: unknown[] = [];
        const answer =
          (entry: typeof confirmed | typeof previewed) => (input: unknown) =>
            Effect.sync(() => {
              calls.push([entry.operation, input]);
              return { ok: true as const, value: entry.result };
            });
        const cli = makeCli({
          [confirmed.operation]: answer(confirmed),
          [previewed.operation]: answer(previewed),
        } as Partial<CliDependencies> as CliDependencies);
        assert.equal(
          yield* cli(
            ["--json", "hold", name, "--input-stdin", "--yes"],
            "0.0.0",
            output.io,
          ),
          0,
        );
        assert.deepEqual(calls, [
          [previewed.operation, previewed.input],
          [confirmed.operation, confirmed.input],
        ]);
        assert.equal(
          (
            JSON.parse(output.stdout.join("")) as {
              result: { command: string };
            }
          ).result.command,
          confirmed.result.method,
        );
      }),
    ));
});

void test("hold text output never carries the confirmation proof", () =>
  Effect.runPromise(
    Effect.forEach(
      cases,
      (entry) =>
        Effect.gen(function* () {
          const output = capture(entry.input);
          const cli = makeCli(
            dependencies(entry.operation, () =>
              Effect.succeed({ ok: true, value: entry.result }),
            ),
          );
          assert.equal(
            yield* cli(["hold", ...entry.action], "0.0.0", output.io),
            0,
          );
          const text = output.stdout.join("");
          assert.equal(text.includes(confirmation.proof), false);
          assert.ok(text.includes(holdId));
        }),
      { discard: true },
    ),
  ));

const invalidSyntax = [
  [],
  ["place"],
  ["release", holdId],
  ["list", "extra"],
  ["list", "--state", "all"],
  ["list", "--limit", "101"],
  ["place", "--dry-run"],
  ["place", "--confirm-stdin", "--yes"],
  ["release", "--confirm-stdin", "extra"],
] as const;
invalidSyntax.forEach((action) => {
  void test(`hold rejects syntax '${action.join(" ")}' before transport`, () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const output = capture(placeInput);
        const cli = makeCli({} as CliDependencies);
        assert.equal(
          yield* cli(["--json", "hold", ...action], "0.0.0", output.io),
          64,
        );
        assert.deepEqual(output.stdout, []);
        assert.equal(
          JSON.parse(output.stderr.join("")).error.code,
          "invalid_argument",
        );
      }),
    ));
});

[
  { ...placeInput, targets: [{ id: "all", kind: "node" }] },
  { ...placeInput, targets: [] },
  { ...placeInput, running: "kill" },
  { ...placeInput, actorId: "actor_forged" },
  { ...placeInput, ...confirmation, proof: "short" },
].forEach((input) => {
  void test("hold rejects a non-exact or forged place input before transport", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const output = capture(input);
        const cli = makeCli({} as CliDependencies);
        assert.equal(
          yield* cli(
            ["--json", "hold", "place", "--confirm-stdin"],
            "0.0.0",
            output.io,
          ),
          64,
        );
        assert.equal(
          output.stderr.join("").includes(confirmation.proof),
          false,
        );
      }),
    ));
});

void test("an unverified hold confirmation keeps its exact recovery command ID", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const output = capture({ ...placeInput, ...confirmation });
      const cli = makeCli(
        dependencies("confirmHoldPlace", () =>
          Effect.succeed({
            error: {
              code: "outcome_unknown",
              message: "The mutation result could not be verified.",
              retryable: false,
            },
            ok: false,
          }),
        ),
      );
      assert.equal(
        yield* cli(
          ["--json", "hold", "place", "--confirm-stdin"],
          "0.0.0",
          output.io,
        ),
        76,
      );
      assert.deepEqual(JSON.parse(output.stderr.join("")).recovery, {
        commandId: placeInput.commandId,
      });
    }),
  ));

void test("a held admission exits temporary and names the hold", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const output = capture({});
      const cli = makeCli({
        createSession: () =>
          Effect.succeed({
            error: {
              code: "held",
              message: `Project project_01 is held by ${holdId}; release the hold to admit new work.`,
              retryable: false,
            },
            ok: false,
          }),
      } as Partial<CliDependencies> as CliDependencies);
      assert.equal(
        yield* cli(
          ["session", "create", "--workspace", "workspace_01"],
          "0.0.0",
          output.io,
        ),
        75,
      );
      assert.ok(output.stderr.join("").includes(holdId));
    }),
  ));

void test("hold place confirms the --json --dry-run output piped back, without the preview's own fields", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const [, previewCase, confirmCase] = cases;
      const preview = capture(previewCase.input);
      const previewCli = makeCli(
        dependencies("previewHoldPlace", () =>
          Effect.succeed({ ok: true, value: previewCase.result }),
        ),
      );
      assert.equal(
        yield* previewCli(
          ["--json", "hold", "place", "--input-stdin", "--dry-run"],
          "0.0.0",
          preview.io,
        ),
        0,
      );
      const piped = JSON.parse(preview.stdout.join("")) as unknown;
      const confirmed: unknown[] = [];
      const output = capture(piped);
      const confirmCli = makeCli(
        dependencies("confirmHoldPlace", (input) =>
          Effect.sync(() => {
            confirmed.push(input);
            return { ok: true, value: confirmCase.result };
          }),
        ),
      );
      assert.equal(
        yield* confirmCli(
          ["--json", "hold", "place", "--confirm-stdin"],
          "0.0.0",
          output.io,
        ),
        0,
      );
      assert.deepEqual(confirmed, [confirmCase.input]);
    }),
  ));

void test("hold place without a flag or a person previews nothing and names the flags", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const calls: unknown[] = [];
      const output = capture(placeInput);
      const cli = makeCli(
        dependencies("previewHoldPlace", (input) =>
          Effect.sync(() => {
            calls.push(input);
            return {
              error: { code: "x", message: "x", retryable: false },
              ok: false,
            };
          }),
        ),
      );
      assert.equal(
        yield* cli(["hold", "place", "--input-stdin"], "0.0.0", output.io),
        64,
      );
      assert.deepEqual(calls, []);
      assert.match(output.stderr.join(""), /--dry-run.*--confirm-stdin/u);
    }),
  ));

void test("hold place from options needs a target, a reason and a confirmation flag, and previews nothing without them", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const calls: unknown[] = [];
      const output = capture(placeInput);
      const cli = makeCli(
        dependencies("previewHoldPlace", (input) =>
          Effect.sync(() => {
            calls.push(input);
            return { ok: true, value: cases[5].result };
          }),
        ),
      );
      const place = ["--json", "hold", "place", "--project", "project_01"];
      assert.equal(yield* cli([...place, "--dry-run"], "0.0.0", output.io), 64);
      assert.equal(
        yield* cli(
          ["hold", "place", "--reason", "Leak", "--dry-run"],
          "0.0.0",
          output.io,
        ),
        64,
      );
      assert.equal(
        yield* cli([...place, "--reason", "Leak"], "0.0.0", output.io),
        64,
      );
      assert.deepEqual(calls, []);
      assert.match(
        output.stderr.join(""),
        /Name '--project' or '--connection', and '--reason'/u,
      );
      assert.match(output.stderr.join(""), /'--dry-run'.*'--yes'/u);
    }),
  ));
