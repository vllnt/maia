import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import type { LocalNodeRequestPayload } from "@maiaos/protocol";
import { Effect, Semaphore } from "effect";
import { TestClock } from "effect/testing";
import { expect } from "vitest";

import { executeLocalControlRequest } from "../application/index.js";
import { RepositoryInspector } from "../project-workspace/repository/index.js";
import { createSession } from "../session/storage/index.js";
import { sessionCreateRequestDigest } from "../session/storage/record/index.js";
import type { NodeDatabaseResource } from "../storage/database/index.js";
import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../storage/schema/index.js";
import {
  seedSessionTestWorkspace,
  sessionTestRecordedAt,
} from "../testing/database.js";

import { AgentDefinitionResolver } from "./definition-resolver.js";
import { makeAgentPermissionDatabaseOperations } from "./permission-database-operations.js";
import { SHIPPED_AGENT_DEFINITIONS } from "./shipped-definitions.js";

const inaccessible = (): never => {
  throw new Error("Unrelated service accessed");
};
const fixture = Effect.gen(function* () {
  const root = yield* Effect.acquireRelease(
    Effect.sync(() => mkdtempSync(join(tmpdir(), "maia-grant-handler-"))),
    (path) =>
      Effect.sync(() => {
        rmSync(path, { force: true, recursive: true });
      }),
  );
  const db = yield* Effect.acquireRelease(
    Effect.sync(() => new DatabaseSync(join(root, "test.sqlite"))),
    (database) =>
      Effect.sync(() => {
        database.close();
      }),
  );
  yield* Effect.sync(() => {
    configureDatabase(db);
    applyMigrations(db, LATEST_SCHEMA_VERSION, sessionTestRecordedAt);
    seedSessionTestWorkspace(db, {
      projectId: "project_01",
      revision: 2n,
      workspaceId: "workspace_01",
    });
  });
  const resolver = yield* AgentDefinitionResolver;
  const reference = SHIPPED_AGENT_DEFINITIONS[0].reference;
  const snapshot = yield* resolver.resolve(reference);
  const session = yield* Effect.sync(() => {
    const parameters = {
      commandId: "create",
      definitionRef: reference,
      expectedRevision: "0" as const,
      workspaceId: "workspace_01",
    };
    return createSession(
      db,
      {
        actorId: "actor_local_user",
        definitionSnapshot: snapshot,
        parameters,
        requestDigest: sessionCreateRequestDigest(parameters),
      },
      sessionTestRecordedAt,
    ).session;
  });
  const operations = makeAgentPermissionDatabaseOperations(
    db,
    yield* Semaphore.make(1),
  );
  const services: Parameters<typeof executeLocalControlRequest>[0] = {
    get codex(): never {
      return inaccessible();
    },
    database: operations as NodeDatabaseResource,
    get execution(): never {
      return inaccessible();
    },
    get installedHarnesses(): never {
      return inaccessible();
    },
    get maiaVersion(): never {
      return inaccessible();
    },
    get monitor(): never {
      return inaccessible();
    },
    profile: "test",
    get runtimeDirectory(): never {
      return inaccessible();
    },
    get terminal(): never {
      return inaccessible();
    },
  };
  const execute = (request: LocalNodeRequestPayload) =>
    executeLocalControlRequest(
      services,
      request as Parameters<typeof executeLocalControlRequest>[1],
      "handler_correlation",
    ).pipe(
      Effect.provideService(
        RepositoryInspector,
        RepositoryInspector.of({
          inspect: inaccessible,
          revalidate: inaccessible,
        }),
      ),
    );
  const parameters = {
    commandId: "grant",
    definitionRef: reference,
    expectedSessionRevision: session.revision,
    expectedWorkspaceRevision: "2",
    operationIds: ["session.show", "session.list"] as const,
    sessionId: session.id,
    workspaceId: session.workspaceId,
  };
  const state = Effect.sync(() =>
    Object.fromEntries(
      [
        "session_agent_permission_previews",
        "session_agent_permissions",
        "command_receipts",
        "domain_events",
        "aggregate_revisions",
        "sessions",
        "session_runtime_activations",
      ].map((table) => [table, db.prepare(`SELECT * FROM ${table}`).all()]),
    ),
  );
  const preview = execute({
    method: "session.agent-permission.preview",
    parameters,
  });
  return { execute, operations, parameters, preview, state };
}).pipe(
  Effect.provide(AgentDefinitionResolver.layer(SHIPPED_AGENT_DEFINITIONS)),
);

it.effect(
  "public handler derives local actor, commits SQLite grant and recovers exact receipt after expiry",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      const preview = yield* f.preview;
      if (preview.method !== "session.agent-permission.preview")
        throw new Error("Wrong preview method");
      expect(preview.actorId).toBe("actor_local_user");
      expect(preview.operationIds).toEqual(["session.list", "session.show"]);
      expect(preview.proof).toMatch(/^[\w-]{43}$/);
      const request = {
        method: "session.agent-permission.confirm" as const,
        parameters: {
          ...f.parameters,
          inputDigest: preview.inputDigest,
          proof: preview.proof,
        },
      };
      const committed = yield* f.execute(request);
      if (committed.method !== "session.agent-permission.confirm")
        throw new Error("Wrong confirm method");
      expect(committed.delivery).toBe("new");
      expect(committed.grant.actorId).toBe("actor_local_user");
      expect(
        yield* f.operations.readAgentPermissionGrant(f.parameters.sessionId),
      ).toEqual(committed.grant);
      const before = yield* f.state;
      expect(before.session_agent_permission_previews).toHaveLength(0);
      expect(before.session_agent_permissions).toHaveLength(1);
      expect(before.command_receipts).toHaveLength(2);
      // The Session's created, first activity and first status events, and the grant.
      expect(before.domain_events).toHaveLength(4);
      expect(before.session_runtime_activations).toHaveLength(0);
      yield* TestClock.adjust("3 minutes");
      expect(yield* f.execute(request)).toEqual({
        ...committed,
        delivery: "duplicate",
      });
      expect(yield* f.state).toEqual(before);
    }).pipe(Effect.scoped),
);

it.effect("public confirmation cannot consume another actor's preview", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    const preview = yield* f.operations.previewAgentPermission({
      actorId: "actor_other",
      parameters: f.parameters,
    });
    const before = yield* f.state;
    const error = yield* f
      .execute({
        method: "session.agent-permission.confirm",
        parameters: {
          ...f.parameters,
          inputDigest: preview.inputDigest,
          proof: preview.proof,
        },
      })
      .pipe(Effect.flip);
    expect(error.code).toBe("storage_conflict");
    expect(yield* f.state).toEqual(before);
  }).pipe(Effect.scoped),
);

(
  [
    "session.agent-permission.preview",
    "session.agent-permission.confirm",
  ] as const
).forEach((method) => {
  (
    [
      ["actor override", { actorId: "actor_other" }],
      ["malformed scope", { workspaceId: "" }],
      ["foreign workspace", { workspaceId: "workspace_other" }],
      [
        "human-only operation",
        { operationIds: ["session.agent-permission.confirm"] },
      ],
    ] as const
  ).forEach(([name, patch]) => {
    it.effect(`${method} rejects ${name} without durable changes`, () =>
      Effect.gen(function* () {
        const f = yield* fixture;
        const preview = yield* f.preview;
        if (preview.method !== "session.agent-permission.preview")
          throw new Error("Wrong preview method");
        const parameters =
          method === "session.agent-permission.confirm"
            ? {
                ...f.parameters,
                inputDigest: preview.inputDigest,
                proof: preview.proof,
              }
            : f.parameters;
        const before = yield* f.state;
        // Bypass static typing to probe the exported handler's runtime boundary.
        const error = yield* f
          .execute({
            method,
            parameters: { ...parameters, ...patch },
          } as LocalNodeRequestPayload)
          .pipe(Effect.flip);
        expect(error.code).toBe(
          name === "foreign workspace" ? "storage_conflict" : "storage_failed",
        );
        expect(yield* f.state).toEqual(before);
      }).pipe(Effect.scoped),
    );
  });
});
