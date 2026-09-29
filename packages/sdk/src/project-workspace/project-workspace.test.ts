import assert from "node:assert/strict";
import test from "node:test";

import { MAIA_PROTOCOL_VERSION } from "@maiaos/protocol";
import { Effect, Ref } from "effect";

import { createLocalNodeClient, MaiaClientError } from "../index.js";

const at = "2026-08-21T00:00:00.000Z";
const create = {
  commandId: "command_01",
  containerId: "container_01",
  expectedContainerRevision: "1",
  name: "Notes",
};
const rename = {
  commandId: "command_01",
  containerId: "container_01",
  expectedRevision: "1",
  name: "Notes",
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
  issuedAt: at,
};
const project = {
  createdAt: at,
  id: "project_01",
  name: "Notes",
  revision: "1",
  schemaVersion: 1,
  updatedAt: at,
};
const receipt = {
  actorId: issued.actorId,
  aggregateRevision: "1",
  commandId: create.commandId,
  createdAt: at,
  eventCursor: "1",
  method: "project.create.confirm",
  receiptId: "receipt_01",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: project.id, type: "project" },
  updatedAt: at,
};
const created = {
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
};
const renamed = {
  actorId: issued.actorId,
  commandId: create.commandId,
  containerId: create.containerId,
  delivery: "new",
  expectedRevision: "1",
  inputDigest: confirmation.inputDigest,
  method: "project.rename.confirm",
  project: { ...project, revision: "2" },
  receipt: {
    ...receipt,
    aggregateRevision: "2",
    method: "project.rename.confirm",
  },
};
const clientFor = (
  result: unknown,
  capture?: (payload: unknown, signal: AbortSignal | undefined) => void,
) =>
  createLocalNodeClient({
    request: (envelope, options) =>
      Effect.runPromise(
        Effect.sync(() => {
          capture?.(envelope.payload, options?.signal);
          return {
            correlationId: envelope.messageId,
            kind: "response",
            messageId: "response_01",
            payload: { ok: true, result },
            protocolVersion: MAIA_PROTOCOL_VERSION,
          };
        }),
      ),
  });
const options = {
  messageId: "request_01",
  signal: new AbortController().signal,
};
const cases = [
  {
    invoke: (client: ReturnType<typeof clientFor>) =>
      client.previewProjectCreate(create, options),
    method: "project.create.preview",
    parameters: create,
    result: {
      ...create,
      ...issued,
      method: "project.create.preview",
      projectId: project.id,
    },
  },
  {
    invoke: (client: ReturnType<typeof clientFor>) =>
      client.previewProjectRename(rename, options),
    method: "project.rename.preview",
    parameters: rename,
    result: { ...rename, ...issued, method: "project.rename.preview" },
  },
  {
    invoke: (client: ReturnType<typeof clientFor>) =>
      client.confirmProjectCreate({ ...create, ...confirmation }, options),
    method: "project.create.confirm",
    parameters: { ...create, ...confirmation },
    result: created,
  },
  {
    invoke: (client: ReturnType<typeof clientFor>) =>
      client.confirmProjectRename({ ...rename, ...confirmation }, options),
    method: "project.rename.confirm",
    parameters: { ...rename, ...confirmation },
    result: renamed,
  },
];
void test("Project metadata SDK preserves four mappings, cancellation and duplicate receipts", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* Effect.forEach(cases, (entry) =>
        Effect.gen(function* () {
          const client = clientFor(entry.result, (payload, signal) => {
            assert.deepEqual(payload, {
              method: entry.method,
              parameters: entry.parameters,
            });
            assert.equal(signal, options.signal);
          });
          assert.deepEqual(
            yield* Effect.promise<unknown>(() => entry.invoke(client)),
            entry.result,
          );
        }),
      );
      const duplicate = { ...created, delivery: "duplicate" };
      assert.deepEqual(
        yield* Effect.promise(() =>
          clientFor(duplicate).confirmProjectCreate(
            { ...create, ...confirmation },
            options,
          ),
        ),
        duplicate,
      );
    }),
  ));
void test("Project metadata SDK rejects response mismatches without exposing proofs", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* Effect.forEach(cases, (entry) =>
        Effect.gen(function* () {
          const patches = entry.method.endsWith(".preview")
            ? [
                { commandId: "other" },
                { name: "other" },
                { containerId: "container_other" },
                ...(entry.method.startsWith("project.create")
                  ? [{ expectedContainerRevision: "2" }]
                  : [
                      { expectedRevision: "2" },
                      { projectId: "project_other" },
                    ]),
              ]
            : [
                { inputDigest: `sha256:${"b".repeat(64)}` },
                { containerId: "container_other" },
                {
                  project: {
                    ...("project" in entry.result
                      ? entry.result.project
                      : project),
                    name: "other",
                  },
                },
              ];
          yield* Effect.forEach(patches, (patch) =>
            Effect.gen(function* () {
              const failure = yield* Effect.tryPromise<unknown, unknown>({
                catch: (error) => error,
                try: () =>
                  entry.invoke(clientFor({ ...entry.result, ...patch })),
              }).pipe(Effect.flip);
              assert.ok(failure instanceof MaiaClientError);
              assert.equal(
                failure.code,
                entry.method.endsWith(".confirm")
                  ? "outcome_unknown"
                  : "invalid_response",
              );
              assert.ok(!failure.message.includes(confirmation.proof));
            }),
          );
        }),
      );
    }),
  ));
const invalid = (error: unknown) =>
  error instanceof MaiaClientError && error.code === "outcome_unknown";
void test("Project confirmations reject internally consistent wrong targets, commands and revisions", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const createMismatches = [
        { ...created, containerRevision: "3", expectedContainerRevision: "2" },
        {
          ...created,
          commandId: "other",
          receipt: { ...receipt, commandId: "other" },
        },
        { ...created, receipt: { ...receipt, actorId: "other" } },
      ];
      yield* Effect.forEach(createMismatches, (result) =>
        Effect.promise(() =>
          assert.rejects(
            clientFor(result).confirmProjectCreate(
              { ...create, ...confirmation },
              options,
            ),
            invalid,
          ),
        ),
      );
      const renameMismatches = [
        {
          ...renamed,
          project: { ...renamed.project, id: "project_other" },
          receipt: {
            ...renamed.receipt,
            target: { id: "project_other", type: "project" },
          },
        },
        {
          ...renamed,
          expectedRevision: "2",
          project: { ...renamed.project, revision: "3" },
          receipt: { ...renamed.receipt, aggregateRevision: "3" },
        },
        {
          ...renamed,
          commandId: "other",
          receipt: { ...renamed.receipt, commandId: "other" },
        },
      ];
      yield* Effect.forEach(renameMismatches, (result) =>
        Effect.promise(() =>
          assert.rejects(
            clientFor(result).confirmProjectRename(
              { ...rename, ...confirmation },
              options,
            ),
            invalid,
          ),
        ),
      );
    }),
  ));

void test("Project confirmation cancelled before dispatch stays a known non-dispatch", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const calls = yield* Ref.make(0);
      const controller = new AbortController();
      controller.abort();
      const client = clientFor(created, () => {
        Effect.runSync(Ref.update(calls, (n) => n + 1));
      });
      yield* Effect.promise(() =>
        assert.rejects(
          client.confirmProjectCreate(
            { ...create, ...confirmation },
            { messageId: "cancelled_request", signal: controller.signal },
          ),
          (error: unknown) =>
            error instanceof MaiaClientError && error.code === "cancelled",
        ),
      );
      assert.equal(yield* Ref.get(calls), 0);
    }),
  ));

void test("Project metadata SDK rejects malformed requests before transport", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const calls = yield* Ref.make(0);
      const client = createLocalNodeClient({
        request: () =>
          Effect.runPromise(
            Ref.update(calls, (n) => n + 1).pipe(Effect.as({})),
          ),
      });
      const invalid = yield* Effect.tryPromise({
        catch: (error) => error,
        try: () =>
          client.confirmProjectCreate(
            { ...create, ...confirmation, proof: "bad" },
            options,
          ),
      }).pipe(Effect.flip);
      assert.ok(invalid instanceof MaiaClientError);
      assert.equal(invalid.code, "invalid_request");
      assert.equal(yield* Ref.get(calls), 0);
    }),
  ));
