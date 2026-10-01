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

void test("routes typed project and workspace queries through the neutral client", async () => {
  const methods: string[] = [];
  const client = createLocalNodeClient({
    request(envelope) {
      const payload = envelope.payload as { readonly method: string };
      methods.push(payload.method);
      const result =
        payload.method === "project.list"
          ? { items: [], method: "project.list" }
          : {
              checkouts: [],
              method: "workspace.show",
              workspace: {
                createdAt: "2026-08-09T20:00:00.000Z",
                id: "workspace_01",
                kind: "local-main",
                name: "main",
                projectId: "project_01",
                revision: "1",
                schemaVersion: 1,
                state: "ready",
                updatedAt: "2026-08-09T20:00:00.000Z",
              },
            };
      return Promise.resolve({
        correlationId: envelope.messageId,
        kind: "response",
        messageId: `response_${String(methods.length)}`,
        payload: { ok: true, result },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      });
    },
  });

  await assert.doesNotReject(
    client.listProjects(
      { afterCursor: "0", limit: 20 },
      { messageId: "request_project_list" },
    ),
  );
  await assert.doesNotReject(
    client.showWorkspace(
      { workspaceId: "workspace_01" },
      { messageId: "request_workspace_show" },
    ),
  );
  assert.deepEqual(methods, ["project.list", "workspace.show"]);
});

void test("routes typed multi-project Workspace operations", async () => {
  const methods: string[] = [];
  const recordedAt = "2026-08-09T20:00:00.000Z";
  const workspace = {
    createdAt: recordedAt,
    id: "workspace_01",
    kind: "local-main",
    name: "main",
    projectId: "project_01",
    revision: "2",
    schemaVersion: 1,
    state: "ready",
    updatedAt: recordedAt,
  } as const;
  const context = {
    contextRevision: "2",
    schemaVersion: 1,
    systemPromptInput: {
      contextRevision: "2",
      focus: { projectId: "project_02", repositoryId: "repository_02" },
      members: [
        {
          projectId: "project_01",
          projectRevision: "1",
          repositoryId: "repository_01",
          repositoryRevision: "1",
        },
        {
          projectId: "project_02",
          projectRevision: "1",
          repositoryId: "repository_02",
          repositoryRevision: "1",
        },
      ],
      schemaVersion: 1,
      workspaceId: workspace.id,
      workspaceRevision: workspace.revision,
    },
    updatedAt: recordedAt,
    workspaceId: workspace.id,
    workspaceRevision: workspace.revision,
  } as const;
  const receipt = (method: string) => ({
    actorId: "actor_local_user",
    aggregateRevision: workspace.revision,
    commandId: "command_01",
    createdAt: recordedAt,
    eventCursor: "2",
    method,
    receiptId: "receipt_01",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: workspace.id, type: "workspace" },
    updatedAt: recordedAt,
  });
  const client = createLocalNodeClient({
    request(envelope) {
      const payload = envelope.payload as { readonly method: string };
      methods.push(payload.method);
      let result: unknown = { context, method: payload.method, workspace };
      if (payload.method === "workspace.membership.attach") {
        result = {
          context,
          delivery: "new",
          membership: {
            projectId: "project_02",
            repositoryId: "repository_02",
            workspaceId: workspace.id,
          },
          method: payload.method,
          receipt: receipt(payload.method),
          workspace,
        };
      }
      if (payload.method === "workspace.select") {
        result = {
          context,
          delivery: "new",
          method: payload.method,
          receipt: receipt(payload.method),
          workspace,
        };
      }
      if (envelope.messageId === "request_bad_attach") {
        result = {
          ...(result as Record<string, unknown>),
          receipt: { ...receipt(payload.method), commandId: "command_other" },
        };
      }
      if (envelope.messageId === "request_bad_select") {
        result = {
          ...(result as Record<string, unknown>),
          context: {
            ...context,
            systemPromptInput: {
              ...context.systemPromptInput,
              focus: {
                projectId: "project_01",
                repositoryId: "repository_01",
              },
            },
          },
        };
      }
      return Promise.resolve({
        correlationId: envelope.messageId,
        kind: "response",
        messageId: `response_${String(methods.length)}`,
        payload: { ok: true, result },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      });
    },
  });

  await client.attachWorkspaceMembership(
    {
      commandId: "command_01",
      expectedContextRevision: "1",
      expectedWorkspaceRevision: "1",
      projectId: "project_02",
      repositoryId: "repository_02",
      workspaceId: "workspace_01",
    },
    { messageId: "request_workspace_attach" },
  );
  await client.selectWorkspace(
    {
      commandId: "command_01",
      expectedActiveContextRevision: "1",
      expectedActiveWorkspaceId: "workspace_01",
      expectedContextRevision: "1",
      expectedWorkspaceRevision: "1",
      projectId: "project_02",
      repositoryId: "repository_02",
      workspaceId: "workspace_01",
    },
    { messageId: "request_workspace_select" },
  );
  await client.showWorkspaceContext(
    {},
    { messageId: "request_workspace_context" },
  );
  assert.deepEqual(methods, [
    "workspace.membership.attach",
    "workspace.select",
    "workspace.context.show",
  ]);
  const mutation = {
    commandId: "command_01",
    expectedContextRevision: "1",
    expectedWorkspaceRevision: "1",
    projectId: "project_02",
    repositoryId: "repository_02",
    workspaceId: "workspace_01",
  } as const;
  await assert.rejects(
    client.attachWorkspaceMembership(mutation, {
      messageId: "request_bad_attach",
    }),
    (error: unknown) =>
      error instanceof MaiaClientError && error.code === "invalid_response",
  );
  await assert.rejects(
    client.selectWorkspace(
      {
        ...mutation,
        expectedActiveContextRevision: "1",
        expectedActiveWorkspaceId: "workspace_01",
      },
      { messageId: "request_bad_select" },
    ),
    (error: unknown) =>
      error instanceof MaiaClientError && error.code === "invalid_response",
  );
});
