import assert from "node:assert/strict";
import test from "node:test";

import {
  createLocalNodeClient,
  MAIA_PROTOCOL_VERSION,
  MaiaClientError,
} from "@maiaos/sdk";
import { Effect, Ref } from "effect";

import { type CliDependencies, type CliIo, makeCli } from "../index.js";
import { makeCliNodeOperations } from "../local-node/client.js";

import { makeInteractionClient } from "./client.js";

const nil = JSON.parse("null") as null;
const digest = `sha256:${"a".repeat(64)}`;
const createdAt = "2026-09-19T10:00:00.000Z";
const answeredAt = "2026-09-19T10:01:00.000Z";
const create = {
  body: "<script>literal data</script>\nSecond line",
  commandId: "command_create",
  expectedSessionRevision: "1",
  kind: "question",
  origin: { kind: "external-cli" },
  projectId: "project_01",
  sessionId: "session_01",
  subject: "Progress updates",
} as const;
const question = {
  activationId: nil,
  answeredAt: nil,
  answerSchemaDigest: digest,
  body: create.body,
  createdAt,
  expiresAt: nil,
  interactionId: "interaction_01",
  kind: "question",
  lifecycleStatus: "pending",
  origin: create.origin,
  projectId: create.projectId,
  requestingActorId: "actor_01",
  revision: "1",
  schemaVersion: "maia.interaction/v1",
  sessionId: create.sessionId,
  subject: create.subject,
  wakeDisposition: "record-only",
} as const;
const cancel = {
  commandId: "command_cancel",
  expectedRevision: "1",
  interactionId: question.interactionId,
} as const;
const answer = {
  kind: "text",
  value: "PRIVATE_ANSWER_SENTINEL\nDecisions and blockers",
} as const;
const respond = { ...cancel, answer, commandId: "command_answer" };
const receipt = (method: string, commandId: string, revision: string) => ({
  actorId: "actor_01",
  aggregateRevision: revision,
  commandId,
  createdAt: revision === "1" ? createdAt : answeredAt,
  eventCursor: "1",
  method,
  receiptId: "receipt_01",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: question.interactionId, type: "interaction" },
  updatedAt: revision === "1" ? createdAt : answeredAt,
});
const creation = {
  actorId: "actor_01",
  commandId: create.commandId,
  delivery: "new",
  inputDigest: digest,
  interaction: question,
  method: "interaction.create",
  receipt: receipt("interaction.create", create.commandId, "1"),
};
const response = {
  ...creation,
  commandId: respond.commandId,
  expectedRevision: "1",
  interaction: {
    ...question,
    answer,
    answeredAt,
    lifecycleStatus: "answered",
    respondingActorId: "actor_01",
    responseDigest: digest,
    revision: "2",
  },
  method: "interaction.respond",
  receipt: receipt("interaction.respond", respond.commandId, "2"),
};
const cancellation = {
  ...creation,
  commandId: cancel.commandId,
  expectedRevision: "1",
  interaction: { ...question, lifecycleStatus: "cancelled", revision: "2" },
  method: "interaction.cancel",
  receipt: receipt("interaction.cancel", cancel.commandId, "2"),
};
const page = {
  items: [question],
  method: "interaction.list",
  projectId: create.projectId,
  sessionId: create.sessionId,
};
const cases = [
  { argv: ["create", "--input-stdin"], input: create, result: creation },
  {
    argv: [
      "list",
      "project_01",
      "session_01",
      "--status",
      "pending",
      "--limit",
      "1",
    ],
    input: {
      lifecycleStatus: "pending",
      limit: 1,
      projectId: create.projectId,
      sessionId: create.sessionId,
    },
    result: page,
  },
  {
    argv: ["show", question.interactionId],
    input: { interactionId: question.interactionId },
    result: { interaction: question, method: "interaction.show" },
  },
  { argv: ["respond", "--input-stdin"], input: respond, result: response },
  { argv: ["cancel", "--input-stdin"], input: cancel, result: cancellation },
] as const;

type FixtureInput = {
  readonly reject?: boolean;
  readonly result?: unknown;
  readonly serverError?: boolean;
  readonly text?: string;
};
const fixture = (input: FixtureInput = {}) =>
  Effect.gen(function* () {
    const stdout = yield* Ref.make<readonly string[]>([]);
    const stderr = yield* Ref.make<readonly string[]>([]);
    const requests = yield* Ref.make<readonly unknown[]>([]);
    const profiles = yield* Ref.make<readonly (string | undefined)[]>([]);
    const io: CliIo = {
      stderr: (text) => {
        Effect.runSync(Ref.update(stderr, (values) => [...values, text]));
      },
      stdin: (bounds) =>
        Effect.runPromise(
          Effect.sync(() => {
            assert.deepEqual(bounds, {
              label: "interaction input",
              maxBytes: 131_072,
              maxChunks: 32,
            });
            return input.text ?? JSON.stringify(create);
          }),
        ),
      stdout: (text) => {
        Effect.runSync(Ref.update(stdout, (values) => [...values, text]));
      },
    };
    const client = createLocalNodeClient({
      request: (envelope, options) =>
        Effect.runPromise(
          Effect.gen(function* () {
            yield* Ref.update(requests, (values) => [
              ...values,
              envelope.payload,
            ]);
            assert.ok(options?.signal instanceof AbortSignal);
            if (input.reject)
              return yield* Effect.fail(
                new MaiaClientError("outcome_unknown", answer.value),
              );
            return {
              correlationId: envelope.messageId,
              kind: "response",
              messageId: "response_01",
              payload: input.serverError
                ? {
                    error: {
                      code: "storage_conflict",
                      message: answer.value,
                      retryable: false,
                    },
                    ok: false,
                  }
                : { ok: true, result: input.result ?? creation },
              protocolVersion: MAIA_PROTOCOL_VERSION,
            };
          }),
        ),
    });
    const cli = makeCli(
      (profile) =>
        makeInteractionClient(
          makeCliNodeOperations({
            connector: (options) =>
              Effect.runPromise(
                Ref.update(profiles, (values) => [
                  ...values,
                  options.profile,
                ]).pipe(
                  Effect.as({
                    client,
                    get descriptor(): never {
                      throw new Error("Unexpected descriptor access.");
                    },
                    get status(): never {
                      throw new Error("Unexpected status read.");
                    },
                  }),
                ),
              ),
            discoveryOptions: { ...(profile === undefined ? {} : { profile }) },
          }),
        ) as CliDependencies,
    );
    return {
      io,
      profiles,
      requests,
      run: (argv: readonly string[]) =>
        Effect.promise(() => cli(argv, "0.0.0", io)),
      stderr,
      stdout,
    };
  });

cases.forEach((entry) => {
  void test(`interaction ${entry.argv[0]} uses one public SDK operation and preserves the receipt/projection`, () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const output = yield* fixture({
          result: entry.result,
          text: JSON.stringify(entry.input),
        });
        assert.equal(
          yield* output.run([
            "--json",
            "--profile",
            "fixture",
            "interaction",
            ...entry.argv,
          ]),
          0,
        );
        assert.deepEqual(yield* Ref.get(output.requests), [
          { method: entry.result.method, parameters: entry.input },
        ]);
        assert.deepEqual(yield* Ref.get(output.profiles), ["fixture"]);
        assert.deepEqual(JSON.parse((yield* Ref.get(output.stdout)).join("")), {
          ok: true,
          result: { command: entry.result.method, result: entry.result },
        });
        assert.deepEqual(yield* Ref.get(output.stderr), []);
      }),
    ));
});

const invalidSyntax = [
  [],
  ["create"],
  ["respond", "--yes"],
  ["cancel", "--input-stdin", "--input-stdin"],
  ["list", "project_01"],
  ["list", "all projects", "session_01"],
  ["list", "project_01", "session_01", "--limit", "101"],
  ["list", "project_01", "session_01", "--status", "running"],
  ["list", "project_01", "session_01", "--after", "x".repeat(1025)],
  ["list", "project_01", "session_01", "--limit", "1", "--limit", "2"],
  ["show"],
  ["show", "all interactions"],
  ["show", "interaction_01", "--yes"],
  ["create", "--input-stdin", "extra"],
] as const;
invalidSyntax.forEach((argv, index) => {
  void test(`interaction rejects malformed syntax case ${String(index)} before discovery`, () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const output = yield* fixture();
        assert.equal(yield* output.run(["--json", "interaction", ...argv]), 64);
        assert.deepEqual(yield* Ref.get(output.profiles), []);
        assert.deepEqual(yield* Ref.get(output.stdout), []);
        assert.ok(
          Buffer.byteLength((yield* Ref.get(output.stderr)).join("")) < 768,
        );
      }),
    ));
});

[
  "not JSON",
  "null",
  "[]",
  JSON.stringify({ ...create, actorId: "actor_other" }),
  JSON.stringify({ ...create, activationId: "activation_01" }),
  JSON.stringify({ ...create, commandId: undefined }),
  JSON.stringify({ ...create, body: "x".repeat(4097) }),
  JSON.stringify({ ...create, subject: "control\u001B[2J" }),
  ` ${" ".repeat(131_072)}${JSON.stringify(create)}`,
].forEach((text, index) => {
  void test(`interaction rejects malformed/bounded JSON case ${String(index)} before discovery`, () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const output = yield* fixture({ text });
        assert.equal(
          yield* output.run([
            "--json",
            "interaction",
            "create",
            "--input-stdin",
          ]),
          64,
        );
        assert.deepEqual(yield* Ref.get(output.profiles), []);
        assert.deepEqual(yield* Ref.get(output.stdout), []);
        assert.ok(
          !(yield* Ref.get(output.stderr)).join("").includes(create.body),
        );
      }),
    ));
});

void test("interaction treats an unverified mutation result as unknown and retains its exact key", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const output = yield* fixture({
        result: {
          ...creation,
          interaction: { ...question, projectId: "project_other" },
        },
      });
      assert.notEqual(
        yield* output.run(["--json", "interaction", "create", "--input-stdin"]),
        0,
      );
      const result = JSON.parse((yield* Ref.get(output.stderr)).join(""));
      assert.equal(result.error.code, "outcome_unknown");
      assert.equal(result.recovery.commandId, create.commandId);
      assert.equal(result.error.retryable, false);
      assert.equal((yield* Ref.get(output.requests)).length, 1);
      assert.deepEqual(yield* Ref.get(output.stdout), []);
    }),
  ));

void test("interaction reports unknown outcomes with the same caller-supplied key and no retry or secret reflection", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const output = yield* fixture({
        reject: true,
        text: JSON.stringify(respond),
      });
      assert.notEqual(
        yield* output.run([
          "--json",
          "interaction",
          "respond",
          "--input-stdin",
        ]),
        0,
      );
      const error = (yield* Ref.get(output.stderr)).join("");
      assert.equal(JSON.parse(error).error.code, "outcome_unknown");
      assert.equal(JSON.parse(error).recovery.commandId, respond.commandId);
      assert.equal(error.includes("PRIVATE_ANSWER_SENTINEL"), false);
      assert.equal((yield* Ref.get(output.requests)).length, 1);
      assert.deepEqual(yield* Ref.get(output.stdout), []);
    }),
  ));
void test("interaction redacts Node error diagnostics and keeps literal text escaped in human output", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const failed = yield* fixture({ serverError: true });
      assert.notEqual(
        yield* failed.run(["--json", "interaction", "create", "--input-stdin"]),
        0,
      );
      assert.equal(
        (yield* Ref.get(failed.stderr))
          .join("")
          .includes("PRIVATE_ANSWER_SENTINEL"),
        false,
      );
      const output = yield* fixture();
      assert.equal(
        yield* output.run(["interaction", "create", "--input-stdin"]),
        0,
      );
      const text = (yield* Ref.get(output.stdout)).join("");
      assert.ok(
        text.includes("Recorded only; does not authorize any operation."),
      );
      assert.ok(text.includes("<script>literal data</script>\\nSecond line"));
      assert.equal(text.split("\n").length, 3);
    }),
  ));
