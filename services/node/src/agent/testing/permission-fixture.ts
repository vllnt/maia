import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AgentPermissionConfirmParameters } from "@maiaos/protocol";
import {
  type AgentDefinition,
  type AgentDefinitionSnapshot,
  encodeAgentDefinition,
} from "@maiaos/protocol/agent-definition";
import { Effect, Semaphore } from "effect";

import { createSession } from "../../session/storage/index.js";
import { sessionCreateRequestDigest } from "../../session/storage/record/index.js";
import {
  makeMigratedTestDatabaseFile,
  seedSessionTestWorkspace,
  sessionTestRecordedAt,
} from "../../testing/database/index.js";
import { AgentDefinitionResolver } from "../definition-resolver/index.js";
import { makeAgentPermissionDatabaseOperations } from "../permission-database-operations.js";

export const actorId = "actor_local_user";
const definition: AgentDefinition = {
  key: "reader",
  name: "Reader",
  prompt: "Read carefully.",
  provenance: {
    kind: "user",
    source: {
      contentDigest: `sha256:${"a".repeat(64)}`,
      key: "source",
      version: "1",
    },
  },
  requestedOperationIds: ["session.show", "session.list"],
  schemaVersion: "maia.agent-definition/v1",
  skillRefs: [],
  version: "1",
};
export const reference = {
  contentDigest: `sha256:${createHash("sha256").update(encodeAgentDefinition(definition)).digest("hex")}`,
  key: definition.key,
  version: definition.version,
};

type TestDatabase = ReturnType<typeof makeMigratedTestDatabaseFile>;

const temporaryRoot = Effect.acquireRelease(
  Effect.sync(() => mkdtempSync(join(tmpdir(), "maia-grant-test-"))),
  (path) =>
    Effect.sync(() => {
      rmSync(path, { force: true, recursive: true });
    }),
);

const closeDatabase = (db: TestDatabase) =>
  Effect.sync(() => {
    if (db.isOpen) db.close();
  });

const seededDatabase = (path: string) =>
  Effect.acquireRelease(
    Effect.sync(() =>
      makeMigratedTestDatabaseFile(path, sessionTestRecordedAt),
    ),
    closeDatabase,
  ).pipe(
    Effect.tap((db) =>
      Effect.sync(() => {
        seedSessionTestWorkspace(db, {
          projectId: "project_01",
          revision: 2n,
          workspaceId: "workspace_01",
        });
      }),
    ),
  );

const createGrantSession = (
  db: TestDatabase,
  snapshot: AgentDefinitionSnapshot,
) => {
  const parameters = {
    commandId: "create",
    definitionRef: reference,
    expectedRevision: "0" as const,
    workspaceId: "workspace_01",
  };
  return createSession(
    db,
    {
      actorId,
      definitionSnapshot: snapshot,
      parameters,
      requestDigest: sessionCreateRequestDigest(parameters),
    },
    sessionTestRecordedAt,
  ).session;
};

const grantParameters = (session: ReturnType<typeof createGrantSession>) => ({
  commandId: "grant",
  definitionRef: reference,
  expectedSessionRevision: session.revision,
  expectedWorkspaceRevision: "2",
  operationIds: ["session.show", "session.list"] as (
    "session.list" | "session.show"
  )[],
  sessionId: session.id,
  workspaceId: session.workspaceId,
});

const readState = (database: TestDatabase) =>
  Effect.sync(() =>
    Object.fromEntries(
      [
        "session_agent_permission_previews",
        "session_agent_permissions",
        "command_receipts",
        "domain_events",
        "aggregate_revisions",
        "sessions",
        "session_runtime_activations",
      ].map((table) => [
        table,
        database.prepare(`SELECT * FROM ${table}`).all(),
      ]),
    ),
  );

export const fixture = Effect.gen(function* () {
  const root = yield* temporaryRoot;
  const path = join(root, "test.sqlite");
  const db = yield* seededDatabase(path);
  const resolver = yield* AgentDefinitionResolver;
  const snapshot = yield* resolver.resolve(reference);
  const session = yield* Effect.sync(() => createGrantSession(db, snapshot));
  const operations = makeAgentPermissionDatabaseOperations(
    db,
    yield* Semaphore.make(1),
  );
  const parameters = grantParameters(session);
  const state = (database = db) => readState(database);
  const preview = () =>
    operations.previewAgentPermission({ actorId, parameters });
  return { db, operations, parameters, path, preview, session, state };
}).pipe(
  Effect.provide(AgentDefinitionResolver.layer([{ definition, reference }])),
);

export const confirmParameters = (
  preview: { readonly inputDigest: string; readonly proof: string },
  parameters: Omit<AgentPermissionConfirmParameters, "inputDigest" | "proof">,
): AgentPermissionConfirmParameters => ({
  ...parameters,
  inputDigest: preview.inputDigest,
  proof: preview.proof,
});
