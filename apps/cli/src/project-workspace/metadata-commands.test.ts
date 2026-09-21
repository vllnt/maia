import assert from "node:assert/strict";
import test from "node:test";

import { createLocalNodeClient, MAIA_PROTOCOL_VERSION } from "@maiaos/sdk";
import { Effect, Ref } from "effect";

import { type CliDependencies, type CliIo, makeCli } from "../index.js";
import { makeCliNodeOperations } from "../local-node/client.js";

import { makeProjectMetadataClient } from "./metadata-client.js";

const create = {
  commandId: "command_01",
  containerId: "container_01",
  expectedContainerRevision: "1",
  name: "Notes",
};
const rename = {
  commandId: "command_02",
  containerId: "container_01",
  expectedRevision: "1",
  name: "Renamed",
  projectId: "project_01",
};
const confirmation = {
  inputDigest: `sha256:${"a".repeat(64)}`,
  proof: "p".repeat(43),
};
const issued = {
  ...confirmation,
  actorId: "actor_local_user",
  expiresAt: "2026-08-21T00:01:00.000Z",
  issuedAt: "2026-08-21T00:00:00.000Z",
};
const project = {
  createdAt: issued.issuedAt,
  id: "project_01",
  name: "Notes",
  revision: "1",
  schemaVersion: 1,
  updatedAt: issued.issuedAt,
};
const receipt = {
  actorId: issued.actorId,
  aggregateRevision: "1",
  commandId: create.commandId,
  createdAt: issued.issuedAt,
  eventCursor: "1",
  method: "project.create.confirm",
  receiptId: "receipt_01",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: project.id, type: "project" },
  updatedAt: issued.issuedAt,
};
const cases = [
  {
    action: "create-preview",
    input: create,
    operation: "previewProjectCreate",
    result: {
      ...create,
      ...issued,
      method: "project.create.preview",
      projectId: project.id,
    },
  },
  {
    action: "rename-preview",
    input: rename,
    operation: "previewProjectRename",
    result: { ...rename, ...issued, method: "project.rename.preview" },
  },
  {
    action: "create-confirm",
    input: { ...create, ...confirmation },
    operation: "confirmProjectCreate",
    result: {
      actorId: issued.actorId,
      commandId: create.commandId,
      containerId: create.containerId,
      containerRevision: "2",
      delivery: "new",
      expectedContainerRevision: "1",
      inputDigest: confirmation.inputDigest,
      method: "project.create.confirm",
      project,
      receipt,
    },
  },
  {
    action: "rename-confirm",
    input: { ...rename, ...confirmation },
    operation: "confirmProjectRename",
    result: {
      actorId: issued.actorId,
      commandId: rename.commandId,
      containerId: rename.containerId,
      delivery: "new",
      expectedRevision: "1",
      inputDigest: confirmation.inputDigest,
      method: "project.rename.confirm",
      project: { ...project, name: rename.name, revision: "2" },
      receipt: {
        ...receipt,
        aggregateRevision: "2",
        commandId: rename.commandId,
        method: "project.rename.confirm",
      },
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
      Effect.runPromise(
        Effect.sync(() => {
          assert.deepEqual(request, {
            label: "Project input",
            maxBytes: 8192,
            maxChunks: 32,
          });
          return JSON.stringify(input);
        }),
      ),
    stdout: (text) => {
      stdout.push(text);
    },
  };
  return { io, stderr, stdout };
};

cases.forEach((entry) => {
  void test(`Project ${entry.action} uses exactly one operation; text never leaks proof`, () =>
    Effect.runPromise(
      Effect.gen(function* () {
        yield* Effect.forEach([true, false], (json) =>
          Effect.gen(function* () {
            const output = capture(entry.input);
            const calls: unknown[] = [];
            const cli = makeCli({
              [entry.operation]: (input: unknown) =>
                Effect.runPromise(
                  Effect.sync(() => {
                    calls.push(input);
                    return { ok: true, value: entry.result };
                  }),
                ),
            } as unknown as CliDependencies);
            assert.equal(
              yield* Effect.promise(() =>
                cli(
                  [
                    ...(json ? ["--json"] : []),
                    "project",
                    entry.action,
                    "--input-stdin",
                  ],
                  "0.0.0",
                  output.io,
                ),
              ),
              0,
            );
            assert.deepEqual(calls, [entry.input]);
            assert.deepEqual(output.stderr, []);
            if (json)
              assert.deepEqual(JSON.parse(output.stdout.join("")), {
                ok: true,
                result: { command: entry.result.method, result: entry.result },
              });
            else
              assert.equal(
                output.stdout.join("").includes(confirmation.proof),
                false,
              );
          }),
        );
      }),
    ));
});

void test("Project rejects shortcuts, forged fields, entire previews, missing fences and malformed stdin before transport", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const invalid = [
        { args: ["create-confirm", "--yes"], input: create },
        { args: ["create-preview"], input: create },
        { args: ["rename-preview", "--input-stdin", "extra"], input: rename },
        {
          args: ["create-preview", "--input-stdin"],
          input: { ...create, projectId: "project_forged" },
        },
        {
          args: ["create-preview", "--input-stdin"],
          input: { ...create, expectedContainerRevision: "0" },
        },
        { args: ["create-confirm", "--input-stdin"], input: cases[0].result },
        {
          args: ["rename-confirm", "--input-stdin"],
          input: { ...rename, ...confirmation, actorId: "actor_forged" },
        },
      ];
      yield* Effect.forEach(invalid, (entry) =>
        Effect.gen(function* () {
          const output = capture(entry.input);
          assert.equal(
            yield* Effect.promise(() =>
              makeCli({} as CliDependencies)(
                ["--json", "project", ...entry.args],
                "0.0.0",
                output.io,
              ),
            ),
            64,
          );
          assert.deepEqual(output.stdout, []);
          assert.equal(
            output.stderr.join("").includes(confirmation.proof),
            false,
          );
        }),
      );
    }),
  ));

void test("Project error projection hides diagnostics and binds ambiguous recovery to input", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const output = capture({ ...create, ...confirmation });
      const cli = makeCli({
        confirmProjectCreate: () =>
          Effect.runPromise(
            Effect.succeed({
              error: {
                code: "outcome_unknown",
                message: confirmation.proof,
                retryable: false,
              },
              ok: false,
              recovery: { commandId: "forged" },
            }),
          ),
      } as unknown as CliDependencies);
      assert.equal(
        yield* Effect.promise(() =>
          cli(
            ["--json", "project", "create-confirm", "--input-stdin"],
            "0.0.0",
            output.io,
          ),
        ),
        76,
      );
      assert.deepEqual(JSON.parse(output.stderr.join("")), {
        error: {
          code: "outcome_unknown",
          message: "Project operation failed.",
          retryable: false,
        },
        ok: false,
        recovery: { commandId: create.commandId },
      });
      assert.deepEqual(output.stdout, []);
    }),
  ));

void test("Project committed-but-invalid acknowledgements preserve exact command recovery", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* Effect.forEach(
        cases.filter((entry) => entry.action.endsWith("confirm")),
        (entry) =>
          Effect.gen(function* () {
            const commits = yield* Ref.make<readonly unknown[]>([]);
            const client = createLocalNodeClient({
              request: (envelope) =>
                Effect.runPromise(
                  Ref.update(commits, (values) => [
                    ...values,
                    entry.result,
                  ]).pipe(
                    Effect.as({
                      correlationId: envelope.messageId,
                      kind: "response",
                      messageId: "response_01",
                      payload: {
                        ok: true,
                        result: {
                          ...entry.result,
                          containerId: "container_other",
                        },
                      },
                      protocolVersion: MAIA_PROTOCOL_VERSION,
                    }),
                  ),
                ),
            });
            const dependencies = makeProjectMetadataClient(
              makeCliNodeOperations({
                connector: () =>
                  Effect.runPromise(
                    Effect.succeed({
                      client,
                      get descriptor(): never {
                        throw new Error("Unexpected descriptor access.");
                      },
                      get status(): never {
                        throw new Error("Unexpected status read.");
                      },
                    }),
                  ),
                discoveryOptions: {},
              }),
            );
            const output = capture(entry.input);
            const cli = makeCli(dependencies as CliDependencies);
            assert.equal(
              yield* Effect.promise(() =>
                cli(
                  ["--json", "project", entry.action, "--input-stdin"],
                  "0.0.0",
                  output.io,
                ),
              ),
              76,
            );
            assert.deepEqual(yield* Ref.get(commits), [entry.result]);
            assert.deepEqual(JSON.parse(output.stderr.join("")), {
              error: {
                code: "outcome_unknown",
                message: "Project operation failed.",
                retryable: false,
              },
              ok: false,
              recovery: { commandId: entry.input.commandId },
            });
            assert.deepEqual(output.stdout, []);
          }),
      );
    }),
  ));

void test("Project stdin and SDK failures never reflect raw causes", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* Effect.forEach(["json", "stdin", "sdk"], (failure) =>
        Effect.gen(function* () {
          const output = capture(create);
          const cli = makeCli({
            previewProjectCreate: () =>
              Effect.runPromise(Effect.fail(new Error(confirmation.proof))),
          } as unknown as CliDependencies);
          const io = {
            ...output.io,
            ...(failure === "json"
              ? { stdin: () => Effect.runPromise(Effect.succeed("{")) }
              : {}),
            ...(failure === "stdin"
              ? {
                  stdin: () =>
                    Effect.runPromise(
                      Effect.fail(new Error(confirmation.proof)),
                    ),
                }
              : {}),
          };
          assert.equal(
            yield* Effect.promise(() =>
              cli(
                ["--json", "project", "create-preview", "--input-stdin"],
                "0.0.0",
                io,
              ),
            ),
            failure === "sdk" ? 70 : 64,
          );
          assert.equal(
            output.stderr.join("").includes(confirmation.proof),
            false,
          );
          assert.deepEqual(output.stdout, []);
        }),
      );
    }),
  ));
