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

const AT = "2026-11-23T10:00:00.000Z";
const DIGEST = `sha256:${"a".repeat(64)}`;
const NONE: unknown = JSON.parse("null");

const change = {
  commandId: "command_01",
  expectedRevision: "0",
  projectId: "project_01",
  text: "Run the tests before you finish.",
} as const;
const instructionsConfirmation = {
  inputDigest: DIGEST,
  proof: "p".repeat(43),
  validUntil: "2026-11-23T10:00:30.000Z",
} as const;
const previewResult = {
  ...change,
  ...instructionsConfirmation,
  actorId: "actor_local_user",
  method: "project.instructions.change.preview",
} as const;
const confirmResult = {
  actorId: "actor_local_user",
  commandId: "command_01",
  delivery: "new",
  digest: DIGEST,
  expectedRevision: "0",
  inputDigest: DIGEST,
  method: "project.instructions.change.confirm",
  projectId: "project_01",
  receipt: {
    actorId: "actor_local_user",
    aggregateRevision: "1",
    commandId: "command_01",
    createdAt: AT,
    eventCursor: "7",
    method: "project.instructions.change.confirm",
    receiptId: "receipt_01",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: "project_01", type: "project-instructions" },
    updatedAt: AT,
  },
  revision: "1",
} as const;
const showResult = {
  instructions: {
    digest: DIGEST,
    projectId: "project_01",
    revision: "1",
    text: change.text,
    updatedAt: AT,
  },
  method: "project.instructions.show",
  projectId: "project_01",
} as const;

const instructionsClient = (result: unknown, seen: unknown[] = []) =>
  createLocalNodeClient({
    request: (envelope) => {
      seen.push(envelope.payload);
      return Effect.runPromise(
        Effect.succeed({
          correlationId: envelope.messageId,
          kind: "response" as const,
          messageId: "response_01",
          payload: { ok: true as const, result },
          protocolVersion: MAIA_PROTOCOL_VERSION,
        }),
      );
    },
  });
const failsWith = (code: string) => (error: unknown) =>
  error instanceof MaiaClientError && error.code === code;

void test("Project instructions SDK maps its three operations to their methods and parameters losslessly", async () => {
  const seen: unknown[] = [];
  const confirm = { ...change, ...instructionsConfirmation };
  assert.deepEqual(
    await instructionsClient(showResult, seen).showProjectInstructions(
      { projectId: "project_01" },
      options,
    ),
    showResult,
  );
  assert.deepEqual(
    await instructionsClient(
      previewResult,
      seen,
    ).previewProjectInstructionsChange(change, options),
    previewResult,
  );
  assert.deepEqual(
    await instructionsClient(
      confirmResult,
      seen,
    ).confirmProjectInstructionsChange(confirm, options),
    confirmResult,
  );
  assert.deepEqual(seen, [
    {
      method: "project.instructions.show",
      parameters: { projectId: "project_01" },
    },
    { method: "project.instructions.change.preview", parameters: change },
    { method: "project.instructions.change.confirm", parameters: confirm },
  ]);
});

void test("show decodes a Project that never had instructions and one whose instructions were cleared", async () => {
  const never = { ...showResult, instructions: NONE };
  assert.deepEqual(
    await instructionsClient(never).showProjectInstructions(
      { projectId: "project_01" },
      options,
    ),
    never,
  );
  const cleared = {
    ...showResult,
    instructions: { ...showResult.instructions, revision: "2", text: "" },
  };
  assert.deepEqual(
    await instructionsClient(cleared).showProjectInstructions(
      { projectId: "project_01" },
      options,
    ),
    cleared,
  );
});

void test("a request the schema refuses never leaves the client", async () => {
  const seen: unknown[] = [];
  const client = instructionsClient(previewResult, seen);
  await Promise.all([
    assert.rejects(
      client.previewProjectInstructionsChange(
        { ...change, text: "é".repeat(32_769) },
        options,
      ),
      failsWith("invalid_request"),
    ),
    assert.rejects(
      client.previewProjectInstructionsChange(
        { ...change, expectedRevision: "01" },
        options,
      ),
      failsWith("invalid_request"),
    ),
    assert.rejects(
      client.confirmProjectInstructionsChange(
        { ...change, ...instructionsConfirmation, proof: "short" },
        options,
      ),
      failsWith("invalid_request"),
    ),
  ]);
  assert.deepEqual(seen, []);
});

void test("a preview or a show that answers for other input is refused", async () => {
  await Promise.all(
    [
      { ...previewResult, text: "Other text." },
      { ...previewResult, projectId: "project_02" },
      { ...previewResult, expectedRevision: "3" },
      { ...previewResult, commandId: "command_02" },
    ].map((result) =>
      assert.rejects(
        instructionsClient(result).previewProjectInstructionsChange(
          change,
          options,
        ),
        MaiaClientError,
      ),
    ),
  );
  await assert.rejects(
    instructionsClient({
      ...showResult,
      projectId: "project_02",
    }).showProjectInstructions({ projectId: "project_01" }, options),
    MaiaClientError,
  );
});

void test("a confirmation whose result differs from its request is an unknown outcome", async () => {
  const confirm = { ...change, ...instructionsConfirmation };
  await Promise.all(
    [
      { ...confirmResult, commandId: "command_02" },
      { ...confirmResult, projectId: "project_02" },
      { ...confirmResult, inputDigest: `sha256:${"b".repeat(64)}` },
      { ...confirmResult, expectedRevision: "1", revision: "2" },
    ].map((result) =>
      assert.rejects(
        instructionsClient(result).confirmProjectInstructionsChange(
          confirm,
          options,
        ),
        failsWith("outcome_unknown"),
      ),
    ),
  );
});

const lifecycle = {
  commandId: "command_02",
  expectedRevision: "1",
  projectId: project.id,
};
const lifecycleCases = (["archive", "restore"] as const).map((verb) => {
  const method = `project.${verb}.confirm` as const;
  return {
    confirm: (client: ReturnType<typeof clientFor>): Promise<unknown> =>
      verb === "archive"
        ? client.confirmProjectArchive(
            { ...lifecycle, ...confirmation },
            options,
          )
        : client.confirmProjectRestore(
            { ...lifecycle, ...confirmation },
            options,
          ),
    confirmed: {
      actorId: issued.actorId,
      commandId: lifecycle.commandId,
      delivery: "new",
      expectedRevision: "1",
      inputDigest: confirmation.inputDigest,
      method,
      project: {
        ...project,
        ...(verb === "archive" ? { archivedAt: at } : {}),
        revision: "2",
      },
      receipt: {
        ...receipt,
        aggregateRevision: "2",
        commandId: lifecycle.commandId,
        method,
      },
    },
    preview: (client: ReturnType<typeof clientFor>): Promise<unknown> =>
      verb === "archive"
        ? client.previewProjectArchive(lifecycle, options)
        : client.previewProjectRestore(lifecycle, options),
    previewed: {
      ...lifecycle,
      ...issued,
      method: `project.${verb}.preview`,
      name: project.name,
    },
    verb,
  };
});
void test("Project archive and restore send one exact request each and refuse an answer for another Project, revision or digest", () =>
  Effect.runPromise(
    Effect.forEach(
      lifecycleCases,
      (entry) =>
        Effect.gen(function* () {
          const sent: unknown[] = [];
          const record = (payload: unknown) => {
            sent.push(payload);
          };
          assert.deepEqual(
            yield* Effect.promise(() =>
              entry.preview(clientFor(entry.previewed, record)),
            ),
            entry.previewed,
          );
          assert.deepEqual(
            yield* Effect.promise(() =>
              entry.confirm(clientFor(entry.confirmed, record)),
            ),
            entry.confirmed,
          );
          assert.deepEqual(sent, [
            { method: `project.${entry.verb}.preview`, parameters: lifecycle },
            {
              method: `project.${entry.verb}.confirm`,
              parameters: { ...lifecycle, ...confirmation },
            },
          ]);
          const previewPatches = [
            { commandId: "other" },
            { expectedRevision: "2" },
            { projectId: "project_other" },
          ];
          yield* Effect.forEach(previewPatches, (patch) =>
            Effect.promise(() =>
              assert.rejects(
                entry.preview(clientFor({ ...entry.previewed, ...patch })),
                (error: unknown) =>
                  error instanceof MaiaClientError &&
                  error.code === "invalid_response",
              ),
            ),
          );
          const confirmPatches = [
            { inputDigest: `sha256:${"b".repeat(64)}` },
            {
              expectedRevision: "2",
              project: { ...entry.confirmed.project, revision: "3" },
              receipt: { ...entry.confirmed.receipt, aggregateRevision: "3" },
            },
            {
              project: { ...entry.confirmed.project, id: "project_other" },
              receipt: {
                ...entry.confirmed.receipt,
                target: { id: "project_other", type: "project" },
              },
            },
          ];
          yield* Effect.forEach(confirmPatches, (patch) =>
            Effect.promise(() =>
              assert.rejects(
                entry.confirm(clientFor({ ...entry.confirmed, ...patch })),
                invalid,
              ),
            ),
          );
        }),
      { discard: true },
    ),
  ));

const discovered = {
  elapsedMilliseconds: 42,
  limited: false,
  method: "project.discover",
  repositories: [
    {
      branch: "main",
      lastActivityAt: "2026-12-01T10:00:00.000Z",
      name: "web",
      path: "/srv/code/web",
      remote: { host: "example.com", repository: "team/web" },
    },
    { name: "notes", path: "/srv/code/notes" },
  ],
  roots: [
    { path: "/srv/code", state: "scanned" },
    { path: "/srv/src", state: "missing" },
  ],
} as const;
const invalidResponse = (error: unknown) =>
  error instanceof MaiaClientError && error.code === "invalid_response";

void test("discoverProjects sends its roots and rejects an answer with a relative path or an extra key", async () => {
  const seen: unknown[] = [];
  assert.deepEqual(
    await clientFor(discovered, (payload) =>
      seen.push(payload),
    ).discoverProjects({ roots: ["/srv/work"] }, options),
    discovered,
  );
  assert.deepEqual(seen, [
    { method: "project.discover", parameters: { roots: ["/srv/work"] } },
  ]);
  await assert.rejects(
    clientFor({
      ...discovered,
      repositories: [{ name: "web", path: "code/web" }],
    }).discoverProjects({}, options),
    invalidResponse,
  );
  await assert.rejects(
    clientFor({ ...discovered, hostName: "machine" }).discoverProjects(
      {},
      options,
    ),
    invalidResponse,
  );
});

const codeHostAccess = {
  host: "example.com",
  permission: "write",
  repository: "team/web",
  state: "connected",
  viewer: "octo",
} as const;
const codeHostFreshness = {
  access: codeHostAccess,
  observedAt: "2026-12-04T10:00:00.000Z",
  refreshing: false,
  workspaceId: "workspace_01",
} as const;
const codeHostPulls = {
  ...codeHostFreshness,
  items: [
    {
      author: "octo",
      checks: "failing",
      draft: true,
      number: 12,
      review: "approved",
      state: "open",
      title: "Add the panel",
      updatedAt: "2026-12-04T09:00:00Z",
      url: "https://example.com/team/web/pull/12",
    },
  ],
  method: "workspace.code-host.pull-requests.list",
  nextCursor: "Y3Vyc29yOjE=",
} as const;
const codeHostIssues = {
  ...codeHostFreshness,
  items: [
    {
      assignees: [],
      comments: 2,
      labels: ["bug"],
      number: 7,
      state: "closed",
      title: "It breaks",
      updatedAt: "2026-12-04T09:00:00Z",
      url: "https://example.com/team/web/issues/7",
    },
  ],
  method: "workspace.code-host.issues.list",
} as const;

void test("code-host reads send their Workspace and reject another operation's answer", async () => {
  const seen: unknown[] = [];
  const capture = (payload: unknown) => seen.push(payload);
  assert.deepEqual(
    await clientFor(
      { ...codeHostFreshness, method: "workspace.code-host.access.show" },
      capture,
    ).showWorkspaceCodeHostAccess(
      { refresh: true, workspaceId: "workspace_01" },
      options,
    ),
    { ...codeHostFreshness, method: "workspace.code-host.access.show" },
  );
  assert.deepEqual(
    await clientFor(codeHostPulls, capture).listWorkspaceCodeHostPullRequests(
      { limit: 1, state: "open", workspaceId: "workspace_01" },
      options,
    ),
    codeHostPulls,
  );
  assert.deepEqual(
    await clientFor(codeHostIssues, capture).listWorkspaceCodeHostIssues(
      { limit: 1, state: "closed", workspaceId: "workspace_01" },
      options,
    ),
    codeHostIssues,
  );
  assert.deepEqual(seen, [
    {
      method: "workspace.code-host.access.show",
      parameters: { refresh: true, workspaceId: "workspace_01" },
    },
    {
      method: "workspace.code-host.pull-requests.list",
      parameters: { limit: 1, state: "open", workspaceId: "workspace_01" },
    },
    {
      method: "workspace.code-host.issues.list",
      parameters: { limit: 1, state: "closed", workspaceId: "workspace_01" },
    },
  ]);
  await assert.rejects(
    clientFor(codeHostIssues).listWorkspaceCodeHostPullRequests(
      { limit: 1, state: "open", workspaceId: "workspace_01" },
      options,
    ),
    invalidResponse,
  );
  await assert.rejects(
    clientFor(codeHostPulls).showWorkspaceCodeHostAccess(
      { workspaceId: "workspace_01" },
      options,
    ),
    invalidResponse,
  );
});
