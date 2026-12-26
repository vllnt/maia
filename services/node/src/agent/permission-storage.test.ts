import { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import type { AgentPermissionConfirmParameters } from "@maiaos/protocol";
import { Effect, Semaphore } from "effect";
import { TestClock } from "effect/testing";
import { expect } from "vitest";

import { startSession } from "../session/storage/index.js";
import { showSession } from "../session/storage/record/index.js";
import { configureDatabase } from "../storage/schema/index.js";
import { sessionTestRecordedAt } from "../testing/database/index.js";

import { makeAgentPermissionDatabaseOperations } from "./permission-database-operations.js";
import { preflightAgentPermissions } from "./permission-preflight.js";
import {
  actorId,
  confirmParameters,
  fixture,
  reference,
} from "./testing/permission-fixture.js";
import { makeAgentWorkerOperationReceiver } from "./worker-operation-receiver.js";

it.effect(
  "dispatches only the owned Session through the receiver and reloads durable grant and scope",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      const receiver = yield* makeAgentWorkerOperationReceiver(f.operations, {
        definitionRef: reference,
        grantRevision: "1",
        sessionId: f.session.id,
        sessionRevision: f.session.revision,
        workspaceId: f.session.workspaceId,
        workspaceRevision: "2",
      });
      const frame = JSON.stringify({
        method: "session.show",
        requestId: "read_1",
        schemaVersion: "maia.agent-worker-operation/v1",
      });
      expect((yield* Effect.exit(receiver.dispatch(frame)))._tag).toBe(
        "Failure",
      );
      const preview = yield* f.preview();
      yield* f.operations.confirmAgentPermission({
        actorId,
        parameters: confirmParameters(preview, f.parameters),
      });
      const before = yield* f.state();
      const response = yield* receiver.dispatch(frame);
      expect(response.result.session.id).toBe(f.session.id);
      expect(response.requestId).toBe("read_1");
      yield* Effect.forEach(
        [
          { actorId },
          { sessionId: "other" },
          { parameters: {} },
          { method: "session.list" },
        ],
        (extra) =>
          Effect.gen(function* () {
            expect(
              (yield* Effect.exit(
                receiver.dispatch(
                  JSON.stringify({ ...JSON.parse(frame), ...extra }),
                ),
              ))._tag,
            ).toBe("Failure");
          }),
      );
      expect(
        (yield* Effect.exit(receiver.dispatch(" ".repeat(1025))))._tag,
      ).toBe("Failure");
      expect(yield* f.state()).toEqual(before);
      yield* Effect.sync(() =>
        f.db
          .prepare(
            "UPDATE workspaces SET revision = revision + 1 WHERE workspace_id = ?",
          )
          .run(f.session.workspaceId),
      );
      expect((yield* Effect.exit(receiver.dispatch(frame)))._tag).toBe(
        "Failure",
      );
    }).pipe(Effect.scoped),
);

it.effect(
  "commits a normalized durable grant and one receipt; exact replay survives expiry and SQLite reopen, without enabling bound activation",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      const preview = yield* f.preview();
      expect(preview.actorId).toBe(actorId);
      expect(preview.operationIds).toEqual(["session.list", "session.show"]);
      const parameters = confirmParameters(preview, f.parameters);
      const committed = yield* f.operations.confirmAgentPermission({
        actorId,
        parameters,
      });
      expect(committed.delivery).toBe("new");
      expect(
        yield* f.operations.readAgentPermissionGrant(f.session.id),
      ).toEqual(committed.grant);
      expect(
        f.db
          .prepare(
            "SELECT count(*) AS n FROM session_agent_permission_previews",
          )
          .get(),
      ).toEqual({ n: 0 });
      const before = yield* f.state();
      yield* TestClock.adjust("3 minutes");
      yield* Effect.sync(() => {
        f.db.close();
      });
      const reopened = yield* Effect.acquireRelease(
        Effect.sync(() => {
          const db = new DatabaseSync(f.path);
          configureDatabase(db);
          return db;
        }),
        (db) =>
          Effect.sync(() => {
            if (db.isOpen) db.close();
          }),
      );
      const operations = makeAgentPermissionDatabaseOperations(
        reopened,
        yield* Semaphore.make(1),
      );
      expect(yield* operations.readAgentPermissionGrant(f.session.id)).toEqual(
        committed.grant,
      );
      expect(
        yield* operations.confirmAgentPermission({
          actorId,
          parameters: {
            ...parameters,
            operationIds: [...parameters.operationIds].reverse(),
          },
        }),
      ).toEqual({ ...committed, delivery: "duplicate" });
      expect(yield* f.state(reopened)).toEqual(before);
      const denied = yield* preflightAgentPermissions(
        {
          ...operations,
          showSession: (id) => Effect.sync(() => showSession(reopened, id)),
        },
        { sessionId: f.session.id, workspaceId: f.session.workspaceId },
      ).pipe(Effect.flip);
      expect(denied.code).toBe("command_not_implemented");
      yield* Effect.sync(() => {
        expect(() =>
          startSession(
            reopened,
            {
              actorId,
              parameters: {
                commandId: "start",
                expectedRevision: "1",
                sessionId: f.session.id,
              },
              requestDigest: "start",
            },
            sessionTestRecordedAt,
          ),
        ).toThrow(expect.objectContaining({ code: "command_not_implemented" }));
      });
      expect(yield* f.state(reopened)).toEqual(before);
    }).pipe(Effect.scoped),
);

const patches: readonly (readonly [
  string,
  Partial<AgentPermissionConfirmParameters>,
])[] = [
  ["wrong proof", { proof: "x".repeat(43) }],
  ["wrong digest", { inputDigest: `sha256:${"b".repeat(64)}` }],
  ["wrong command", { commandId: "other_command" }],
  ["wrong session", { sessionId: "session_other" }],
  ["wrong workspace", { workspaceId: "workspace_other" }],
  ["wrong session revision", { expectedSessionRevision: "2" }],
  ["wrong workspace revision", { expectedWorkspaceRevision: "3" }],
  ["wrong definition", { definitionRef: { ...reference, version: "2" } }],
  ["changed operation set", { operationIds: ["session.show"] }],
  ["unrequested operation", { operationIds: ["turn.show"] }],
  [
    "human-only operation",
    { operationIds: ["session.agent-permission.confirm"] },
  ],
];
patches.forEach(([name, patch]) => {
  it.effect(`rejects ${name} without any persisted change`, () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      const preview = yield* f.preview();
      const before = yield* f.state();
      const error = yield* f.operations
        .confirmAgentPermission({
          actorId,
          parameters: { ...confirmParameters(preview, f.parameters), ...patch },
        })
        .pipe(Effect.flip);
      expect(error.code).toBe(
        name === "human-only operation" ? "storage_failed" : "storage_conflict",
      );
      expect(yield* f.state()).toEqual(before);
    }).pipe(Effect.scoped),
  );
});

it.effect(
  "does not recover a consumed receipt for a different actor, proof, or exact scope",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      const preview = yield* f.preview();
      const parameters = confirmParameters(preview, f.parameters);
      const committed = yield* f.operations.confirmAgentPermission({
        actorId,
        parameters,
      });
      const before = yield* f.state();
      yield* Effect.forEach(patches, ([, patch]) =>
        Effect.gen(function* () {
          yield* f.operations
            .confirmAgentPermission({
              actorId,
              parameters: { ...parameters, ...patch },
            })
            .pipe(Effect.flip);
          expect(yield* f.state()).toEqual(before);
        }),
      );
      yield* f.operations
        .confirmAgentPermission({ actorId: "actor_other", parameters })
        .pipe(Effect.flip);
      expect(yield* f.state()).toEqual(before);
      expect(
        yield* f.operations.confirmAgentPermission({ actorId, parameters }),
      ).toEqual({ ...committed, delivery: "duplicate" });
      yield* Effect.sync(() => {
        expect(
          f.db.prepare("SELECT count(*) AS n FROM command_receipts").get(),
        ).toEqual({ n: 2 });
        expect(
          f.db.prepare("SELECT count(*) AS n FROM domain_events").get(),
        ).toEqual({ n: 4 });
        expect(
          f.db
            .prepare("SELECT count(*) AS n FROM session_agent_permissions")
            .get(),
        ).toEqual({ n: 1 });
        [
          "UPDATE session_agent_permissions SET grant_json = '{}'",
          "DELETE FROM session_agent_permissions",
          "INSERT OR REPLACE INTO session_agent_permissions SELECT * FROM session_agent_permissions",
        ].forEach((sql) => {
          expect(() => {
            f.db.exec(sql);
          }).toThrow();
        });
      });
      yield* f.preview().pipe(Effect.flip);
      expect(yield* f.state()).toEqual(before);
    }).pipe(Effect.scoped),
);

(
  [
    "wrong actor",
    "expired",
    "session advanced",
    "workspace advanced",
    "replaced proof",
  ] as const
).forEach((scenario) => {
  it.effect(
    `rejects ${scenario} at confirmation without a grant, receipt, or journal write`,
    () =>
      Effect.gen(function* () {
        const f = yield* fixture;
        const preview = yield* f.preview();
        if (scenario === "expired") yield* TestClock.adjust("2 minutes");
        if (scenario === "session advanced")
          yield* Effect.sync(() => {
            f.db.exec("UPDATE sessions SET revision = revision + 1");
          });
        if (scenario === "workspace advanced")
          yield* Effect.sync(() => {
            f.db.exec("UPDATE workspaces SET revision = revision + 1");
          });
        if (scenario === "replaced proof") yield* f.preview();
        const before = yield* f.state();
        const error = yield* f.operations
          .confirmAgentPermission({
            actorId: scenario === "wrong actor" ? "actor_other" : actorId,
            parameters: confirmParameters(preview, f.parameters),
          })
          .pipe(Effect.flip);
        expect(error.code).toBe("storage_conflict");
        expect(yield* f.state()).toEqual(before);
      }).pipe(Effect.scoped),
  );
});

(["turn.show", "session.agent-permission.confirm"] as const).forEach(
  (operationId) => {
    it.effect(
      `rejects preview for ${operationId} without writing a review`,
      () =>
        Effect.gen(function* () {
          const f = yield* fixture;
          const before = yield* f.state();
          const error = yield* f.operations
            .previewAgentPermission({
              actorId,
              parameters: { ...f.parameters, operationIds: [operationId] },
            })
            .pipe(Effect.flip);
          expect(error.code).toBe(
            operationId === "session.agent-permission.confirm"
              ? "storage_failed"
              : "storage_conflict",
          );
          expect(yield* f.state()).toEqual(before);
        }).pipe(Effect.scoped),
    );
  },
);

it.effect(
  "rolls back the grant and preview consumption if receipt/event commit fails",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      const preview = yield* f.preview();
      yield* Effect.sync(() => {
        f.db.exec(
          "CREATE TRIGGER reject_grant_event BEFORE INSERT ON domain_events BEGIN SELECT RAISE(ABORT, 'fixture'); END",
        );
      });
      const before = yield* f.state();
      yield* f.operations
        .confirmAgentPermission({
          actorId,
          parameters: confirmParameters(preview, f.parameters),
        })
        .pipe(Effect.flip);
      expect(yield* f.state()).toEqual(before);
      yield* Effect.sync(() => {
        f.db.exec("DROP TRIGGER reject_grant_event");
      });
      expect(
        (yield* f.operations.confirmAgentPermission({
          actorId,
          parameters: confirmParameters(preview, f.parameters),
        })).delivery,
      ).toBe("new");
    }).pipe(Effect.scoped),
);
