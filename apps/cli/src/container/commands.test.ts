import assert from "node:assert/strict";
import test from "node:test";

import { createLocalNodeClient, MAIA_PROTOCOL_VERSION } from "@maiaos/sdk";
import { Effect } from "effect";

import { type CliDependencies, type CliIo, makeCli } from "../index.js";
import type { CliNodeResult } from "../local-node/client.js";

import type { ContainerCliDependencies } from "./client.js";
import type { ContainerResult } from "./output.js";

const at = "2026-08-21T00:00:00.000Z";
const container = {
  createdAt: at,
  id: "container_01",
  name: "Personal",
  revision: "1",
  schemaVersion: "maia.container/v1",
  updatedAt: at,
} as const;
const createInput = { commandId: "command_01", name: "Personal" };
const renameInput = {
  ...createInput,
  containerId: container.id,
  expectedRevision: "1",
};
const confirmation = {
  inputDigest: `sha256:${"a".repeat(64)}`,
  proof: "p".repeat(43),
};
const issued = {
  ...confirmation,
  actorId: "actor_local_user",
  expiresAt: "2026-08-21T00:02:00.000Z",
  issuedAt: at,
};
const preview = {
  ...createInput,
  ...issued,
  containerId: container.id,
  method: "container.create.preview",
} as const;
const receipt = {
  actorId: issued.actorId,
  aggregateRevision: "1",
  commandId: createInput.commandId,
  createdAt: at,
  eventCursor: "1",
  method: "container.create.confirm",
  receiptId: "receipt_01",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: container.id, type: "container" },
  updatedAt: at,
} as const;
const created = {
  actorId: issued.actorId,
  commandId: createInput.commandId,
  container,
  delivery: "new",
  inputDigest: confirmation.inputDigest,
  method: receipt.method,
  receipt,
} as const;
const renamed = {
  ...created,
  container: { ...container, revision: "2" },
  expectedRevision: "1",
  method: "container.rename.confirm",
  receipt: {
    ...receipt,
    aggregateRevision: "2",
    method: "container.rename.confirm",
  },
} as const;

const cases = [
  {
    action: ["list", "--limit", "1", "--after", "cursor_01"],
    input: { afterCursor: "cursor_01", limit: 1 },
    operation: "listContainers",
    result: {
      items: [container],
      method: "container.list",
      nextCursor: "cursor_02",
    },
  },
  {
    action: ["show", container.id, "--limit", "1"],
    input: { containerId: container.id, limit: 1 },
    operation: "showContainer",
    result: {
      container,
      method: "container.show",
      nextCursor: "cursor_02",
      projects: [],
    },
  },
  {
    action: ["create-preview", "--input-stdin"],
    input: createInput,
    operation: "previewContainerCreate",
    result: preview,
  },
  {
    action: ["create-confirm", "--input-stdin"],
    input: { ...createInput, ...confirmation },
    operation: "confirmContainerCreate",
    result: created,
  },
  {
    action: ["rename-preview", "--input-stdin"],
    input: renameInput,
    operation: "previewContainerRename",
    result: { ...renameInput, ...issued, method: "container.rename.preview" },
  },
  {
    action: ["rename-confirm", "--input-stdin"],
    input: { ...renameInput, ...confirmation },
    operation: "confirmContainerRename",
    result: renamed,
  },
] as const;

const capture = (input: unknown = createInput) => {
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
            label: "container input",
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

const dependencies = (
  operation: string,
  run: (input: unknown) => Promise<CliNodeResult<ContainerResult>>,
) => ({ [operation]: run }) as Partial<CliDependencies> as CliDependencies;

cases.forEach((entry) => {
  void test(`container ${entry.action[0]} maps exactly one operation and preserves JSON`, () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const output = capture(entry.input);
        const calls: unknown[] = [];
        const cli = makeCli(
          dependencies(entry.operation, (input) =>
            Effect.runPromise(
              Effect.sync(() => {
                calls.push(input);
                return { ok: true, value: entry.result };
              }),
            ),
          ),
        );
        assert.equal(
          yield* Effect.promise(() =>
            cli(["--json", "container", ...entry.action], "0.0.0", output.io),
          ),
          0,
        );
        assert.deepEqual(calls, [entry.input]);
        assert.deepEqual(JSON.parse(output.stdout.join("")), {
          ok: true,
          result: { command: entry.result.method, result: entry.result },
        });
        assert.deepEqual(output.stderr, []);
        assert.ok(Buffer.byteLength(output.stdout.join("")) < 4096);
      }),
    ));
});

void test("container never formats malformed public SDK responses", () =>
  Effect.runPromise(
    Effect.forEach(
      [
        {
          items: [container],
          method: "container.list",
          proof: confirmation.proof,
        },
        {
          items: Array.from({ length: 101 }, (_, index) => ({
            ...container,
            id: `container_${String(index)}`,
          })),
          method: "container.list",
        },
        { items: [], method: "container.list", nextCursor: "invalid cursor" },
      ],
      (result) =>
        Effect.gen(function* () {
          const output = capture();
          const sdk = createLocalNodeClient({
            request: (envelope) =>
              Effect.runPromise(
                Effect.succeed({
                  correlationId: envelope.messageId,
                  kind: "response",
                  messageId: "response_container_test",
                  payload: { ok: true, result },
                  protocolVersion: MAIA_PROTOCOL_VERSION,
                }),
              ),
          });
          const cli = makeCli({
            listContainers: (parameters) =>
              Effect.runPromise(
                Effect.promise(() =>
                  sdk.listContainers(parameters, {
                    messageId: "request_container_bad",
                  }),
                ).pipe(Effect.map((value) => ({ ok: true, value }) as const)),
              ),
          } as CliDependencies);
          assert.equal(
            yield* Effect.promise(() =>
              cli(["--json", "container", "list"], "0.0.0", output.io),
            ),
            70,
          );
          assert.deepEqual(output.stdout, []);
          assert.equal(
            output.stderr.join("").includes(confirmation.proof),
            false,
          );
          assert.ok(Buffer.byteLength(output.stderr.join("")) < 768);
        }),
      { discard: true },
    ),
  ));

const invalidSyntax = [
  [],
  ["create"],
  ["rename"],
  ["list", "extra"],
  ["list", "--limit", "101"],
  ["list", "--limit", "0"],
  ["list", "--after", "x".repeat(1025)],
  ["list", "--limit", "1", "--limit", "2"],
  ["show"],
  ["show", "all"],
  ["show", "container_01", "extra"],
  ["create-preview"],
  ["create-confirm", "--yes"],
  ["rename-preview", "--input-stdin", "extra"],
  ["rename-confirm", "--input-stdin", "--input-stdin"],
] as const;
invalidSyntax.forEach((action) => {
  void test(`container rejects syntax ${action.join(" ").slice(0, 80)} before transport`, () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const output = capture();
        const cli = makeCli({} as CliDependencies);
        assert.equal(
          yield* Effect.promise(() =>
            cli(["--json", "container", ...action], "0.0.0", output.io),
          ),
          64,
        );
        assert.deepEqual(output.stdout, []);
        assert.equal(
          JSON.parse(output.stderr.join("")).error.code,
          "invalid_argument",
        );
        assert.ok(Buffer.byteLength(output.stderr.join("")) < 768);
      }),
    ));
});

[
  // eslint-disable-next-line unicorn/no-null -- Reject JSON null explicitly.
  null,
  [],
  { ...createInput, actorId: "actor_forged" },
  { name: "Missing command" },
  { ...createInput, name: "" },
  { ...preview },
  { ...createInput, ...confirmation, proof: "invalid" },
].forEach((input) => {
  void test("container rejects malformed strict confirmation input without reflecting proof", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const output = capture(input);
        const cli = makeCli({} as CliDependencies);
        assert.equal(
          yield* Effect.promise(() =>
            cli(
              ["--json", "container", "create-confirm", "--input-stdin"],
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
    ));
});

void test("container preview text omits capability proof; confirmation never emits it", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* Effect.forEach(cases.slice(2), (entry) =>
        Effect.gen(function* () {
          const output = capture(entry.input);
          const cli = makeCli(
            dependencies(entry.operation, () =>
              Effect.runPromise(
                Effect.succeed({ ok: true, value: entry.result }),
              ),
            ),
          );
          assert.equal(
            yield* Effect.promise(() =>
              cli(["container", ...entry.action], "0.0.0", output.io),
            ),
            0,
          );
          assert.equal(
            output.stdout.join("").includes(confirmation.proof),
            false,
          );
          assert.deepEqual(output.stderr, []);
        }),
      );
    }),
  ));

void test("container errors are bounded and ambiguous confirmation preserves exact recovery ID", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const output = capture({ ...createInput, ...confirmation });
      const cli = makeCli(
        dependencies("confirmContainerCreate", () =>
          Effect.runPromise(
            Effect.succeed({
              error: {
                code: "outcome_unknown",
                message: confirmation.proof,
                retryable: false,
              },
              ok: false,
              recovery: { commandId: "forged_recovery" },
            }),
          ),
        ),
      );
      assert.equal(
        yield* Effect.promise(() =>
          cli(
            ["--json", "container", "create-confirm", "--input-stdin"],
            "0.0.0",
            output.io,
          ),
        ),
        76,
      );
      assert.deepEqual(JSON.parse(output.stderr.join("")), {
        error: {
          code: "outcome_unknown",
          message: "Container operation failed.",
          retryable: false,
        },
        ok: false,
        recovery: { commandId: createInput.commandId },
      });
      assert.deepEqual(output.stdout, []);
    }),
  ));

void test("container handles malformed JSON, stdin rejection, SDK rejection and output failure without raw causes", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* Effect.forEach(["json", "stdin", "sdk", "output"], (failure) =>
        Effect.gen(function* () {
          const output = capture();
          const operation: ContainerCliDependencies["previewContainerCreate"] =
            () =>
              Effect.runPromise(
                failure === "sdk"
                  ? Effect.fail(new Error(confirmation.proof))
                  : Effect.succeed({ ok: true, value: preview }),
              );
          const cli = makeCli({
            previewContainerCreate: operation,
          } as CliDependencies);
          const io: CliIo = {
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
            ...(failure === "output"
              ? {
                  stdout: () => {
                    throw new Error(confirmation.proof);
                  },
                }
              : {}),
          };
          assert.equal(
            yield* Effect.promise(() =>
              cli(
                ["--json", "container", "create-preview", "--input-stdin"],
                "0.0.0",
                io,
              ),
            ),
            failure === "json" || failure === "stdin" ? 64 : 70,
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
