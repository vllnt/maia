import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import type { AgentDefinitionSnapshot } from "@maiaos/protocol/agent-definition";
import {
  type AgentDefinition,
  encodeAgentDefinition,
} from "@maiaos/protocol/agent-definition";
import { Effect, Semaphore } from "effect";

import { AgentDefinitionResolver } from "../../../agent/definition-resolver.js";
import { makeAgentPermissionDatabaseOperations } from "../../../agent/permission-database-operations.js";
import { createSession } from "../../../session/storage/create.js";
import { showSession } from "../../../session/storage/queries.js";
import { sessionCreateRequestDigest } from "../../../session/storage/request-digest.js";
import {
  makeSessionTestDatabase,
  sessionTestRecordedAt,
} from "../../../testing/database.js";

const actorId = "actor_local_user";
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
  requestedOperationIds: ["session.show"],
  schemaVersion: "maia.agent-definition/v1",
  skillRefs: [],
  version: "1",
};
const reference = {
  contentDigest: `sha256:${createHash("sha256").update(encodeAgentDefinition(definition)).digest("hex")}`,
  key: definition.key,
  version: definition.version,
};

const seed = (db: DatabaseSync, snapshot: AgentDefinitionSnapshot) => {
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

const grant = (
  operations: ReturnType<typeof makeAgentPermissionDatabaseOperations>,
  session: ReturnType<typeof createSession>["session"],
) => {
  const parameters = {
    commandId: "grant",
    definitionRef: reference,
    expectedSessionRevision: session.revision,
    expectedWorkspaceRevision: "2",
    operationIds: ["session.show"] as "session.show"[],
    sessionId: session.id,
    workspaceId: session.workspaceId,
  };
  return Effect.gen(function* () {
    const preview = yield* operations.previewAgentPermission({
      actorId,
      parameters,
    });
    yield* operations.confirmAgentPermission({
      actorId,
      parameters: {
        ...parameters,
        inputDigest: preview.inputDigest,
        proof: preview.proof,
      },
    });
  });
};
const state = (db: DatabaseSync) =>
  Effect.sync(() =>
    Object.fromEntries(
      [
        "session_agent_permissions",
        "command_receipts",
        "domain_events",
        "sessions",
        "workspaces",
      ].map((table) => [table, db.prepare(`SELECT * FROM ${table}`).all()]),
    ),
  );

const database = Effect.acquireRelease(
  Effect.sync(makeSessionTestDatabase),
  (database) =>
    Effect.sync(() => {
      database.close();
    }),
);

// Real disposable SQLite and existing storage fixtures; no provider or user database.
export const operationPortDatabase = Effect.gen(function* () {
  const db = yield* database;
  const resolver = yield* AgentDefinitionResolver;
  const snapshot = yield* resolver.resolve(reference);
  const session = yield* Effect.sync(() => seed(db, snapshot));
  const operations = makeAgentPermissionDatabaseOperations(
    db,
    yield* Semaphore.make(1),
  );
  return {
    binding: {
      definitionRef: reference,
      grantRevision: "1",
      sessionId: session.id,
      sessionRevision: session.revision,
      workspaceId: session.workspaceId,
      workspaceRevision: "2",
    },
    grant: grant(operations, session),
    operations,
    projection: Effect.sync(() => showSession(db, session.id)),
    stale: (table: "sessions" | "workspaces") =>
      Effect.sync(() => {
        db.exec(`UPDATE ${table} SET revision = revision + 1`);
      }),
    state: state(db),
  };
}).pipe(
  Effect.provide(AgentDefinitionResolver.layer([{ definition, reference }])),
);
