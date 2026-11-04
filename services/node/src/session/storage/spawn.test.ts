import { createHash } from "node:crypto";

import { it } from "@effect/vitest";
import {
  type AgentDefinition,
  encodeAgentDefinition,
} from "@maiaos/protocol/agent-definition";
import { Effect } from "effect";
import { expect } from "vitest";

import { AgentDefinitionResolver } from "../../agent/index.js";
import {
  makeSessionTestDatabase,
  sessionTestRecordedAt,
} from "../../testing/database.js";

import { startSession } from "./activation-command.js";
import { createSession } from "./create.js";
import { listSessionEvents } from "./events.js";
import {
  listSessions,
  readDefinitionSnapshot,
  sessionCreateRequestDigest,
  sessionSpawnRequestDigest,
  showSession,
} from "./record/index.js";
import { spawnSession } from "./spawn.js";

const pin = (key: string) => {
  const definition: AgentDefinition = {
    key,
    name: key,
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
  return {
    definition,
    reference: {
      contentDigest: `sha256:${createHash("sha256").update(encodeAgentDefinition(definition)).digest("hex")}`,
      key,
      version: "1",
    },
  };
};

it.effect(
  "spawn retains the verified binding in every projection and rolls back atomically",
  () =>
    Effect.gen(function* () {
      const database = yield* Effect.acquireRelease(
        Effect.sync(makeSessionTestDatabase),
        (db) =>
          Effect.sync(() => {
            db.close();
          }),
      );
      const resolver = yield* AgentDefinitionResolver;
      const snapshot = yield* resolver.resolve(pin("reader").reference);
      yield* Effect.sync(() => {
        const parentParameters = {
          commandId: "parent",
          expectedRevision: "0" as const,
          workspaceId: "workspace_01",
        };
        const parent = createSession(
          database,
          {
            actorId: "actor_local_user",
            parameters: parentParameters,
            requestDigest: sessionCreateRequestDigest(parentParameters),
          },
          sessionTestRecordedAt,
        );
        const parameters = {
          ...parentParameters,
          commandId: "child",
          definitionRef: snapshot.reference,
          harness: "maia-agent" as const,
          parentSessionId: parent.session.id,
        };
        const input = {
          actorId: "actor_local_user",
          definitionSnapshot: snapshot,
          parameters,
          piDetected: false,
          requestDigest: sessionSpawnRequestDigest(parameters),
        };
        const child = spawnSession(database, input, sessionTestRecordedAt);
        expect(child.session.agentDefinitionRef).toEqual(snapshot.reference);
        expect(
          database
            .prepare(
              `SELECT activity, activity_approval_id AS approvalId
               FROM sessions WHERE session_id = ?`,
            )
            .get(child.session.id),
        ).toEqual(
          JSON.parse('{"activity":"idle","approvalId":null}') as object,
        );
        expect(
          database
            .prepare(
              `SELECT payload_json AS payload, command_id AS commandId,
                aggregate_sequence AS sequence,
                (SELECT revision FROM aggregate_revisions
                  WHERE aggregate_type = 'session-activity'
                    AND aggregate_id = ?) AS head
               FROM domain_events
               WHERE aggregate_type = 'session-activity' AND aggregate_id = ?`,
            )
            .all(child.session.id, child.session.id),
        ).toEqual([
          {
            commandId: "child",
            head: 1,
            payload: '{"from":null,"to":"idle"}',
            sequence: 1,
          },
        ]);
        expect(showSession(database, child.session.id).session).toMatchObject(
          child.session,
        );
        expect(
          listSessions(database, {
            afterCursor: "0",
            limit: 10,
            projectId: "project_01",
          }).items,
        ).toContainEqual({
          ...child.session,
          activity: "idle",
          status: "idle",
        });
        expect(readDefinitionSnapshot(database, child.session.id)).toEqual(
          snapshot,
        );
        const { definitionSnapshot: _snapshot, ...replayInput } = input;
        expect(
          spawnSession(database, replayInput, sessionTestRecordedAt),
        ).toEqual({ ...child, delivery: "duplicate" });
        expect(() =>
          startSession(
            database,
            {
              actorId: input.actorId,
              parameters: {
                commandId: "start_child",
                expectedRevision: "1",
                sessionId: child.session.id,
              },
              requestDigest: "start_child",
            },
            sessionTestRecordedAt,
          ),
        ).toThrow(expect.objectContaining({ code: "command_not_implemented" }));
        const tables = [
          "sessions",
          "session_agent_definitions",
          "session_mailboxes",
          "session_spawns",
          "command_receipts",
          "domain_events",
        ];
        const counts = () =>
          tables.map((table) =>
            database.prepare(`SELECT count(*) AS n FROM ${table}`).get(),
          );
        const before = counts();
        [undefined, pin("other")].forEach((definitionSnapshot) => {
          const denied = { ...parameters, commandId: "denied" };
          expect(() =>
            spawnSession(
              database,
              {
                ...input,
                definitionSnapshot,
                parameters: denied,
                requestDigest: sessionSpawnRequestDigest(denied),
              },
              sessionTestRecordedAt,
            ),
          ).toThrow();
          expect(counts()).toEqual(before);
        });
        const activityState = () =>
          database
            .prepare(
              `SELECT
                (SELECT group_concat(session_id || ':' || ifnull(activity, 'none'))
                  FROM sessions) AS checkpoints,
                (SELECT count(*) FROM domain_events
                  WHERE aggregate_type = 'session-activity') AS events,
                (SELECT group_concat(aggregate_id || ':' || revision)
                  FROM aggregate_revisions
                  WHERE aggregate_type = 'session-activity') AS head`,
            )
            .get();
        const activityBefore = activityState();
        expect(activityBefore?.checkpoints).not.toContain(":none");
        expect(Number(activityBefore?.events)).toBe(
          Number(
            database.prepare("SELECT count(*) AS n FROM sessions").get()?.n,
          ),
        );
        database.exec(
          `CREATE TEMP TRIGGER refuse_checkpoint BEFORE UPDATE OF activity ON sessions
           BEGIN SELECT RAISE(ABORT, 'settle'); END`,
        );
        const settling = { ...parameters, commandId: "settle_spawn" };
        expect(() =>
          spawnSession(
            database,
            {
              ...input,
              parameters: settling,
              requestDigest: sessionSpawnRequestDigest(settling),
            },
            sessionTestRecordedAt,
          ),
        ).toThrow("settle");
        database.exec("DROP TRIGGER refuse_checkpoint");
        expect(counts()).toEqual(before);
        expect(activityState()).toEqual(activityBefore);
        database.exec(
          "CREATE TRIGGER reject_spawn_event BEFORE INSERT ON domain_events BEGIN SELECT RAISE(ABORT, 'fixture'); END",
        );
        const rollback = { ...parameters, commandId: "rollback_spawn" };
        expect(() =>
          spawnSession(
            database,
            {
              ...input,
              parameters: rollback,
              requestDigest: sessionSpawnRequestDigest(rollback),
            },
            sessionTestRecordedAt,
          ),
        ).toThrow();
        expect(counts()).toEqual(before);
        database.exec("DROP TRIGGER reject_spawn_event");
        const { definitionRef: _reference, ...unboundParameters } = {
          ...parameters,
          commandId: "unbound_child",
        };
        const unbound = spawnSession(
          database,
          {
            actorId: input.actorId,
            parameters: unboundParameters,
            piDetected: false,
            requestDigest: sessionSpawnRequestDigest(unboundParameters),
          },
          sessionTestRecordedAt,
        );
        expect(unbound.session.agentDefinitionRef).toBeUndefined();
        expect(showSession(database, unbound.session.id).session).toMatchObject(
          unbound.session,
        );
      });
    }).pipe(
      Effect.provide(AgentDefinitionResolver.layer([pin("reader")])),
      Effect.scoped,
    ),
);

it.effect(
  "binds two ordinary verified definitions atomically, replays pins, and denies activation",
  () =>
    Effect.gen(function* () {
      const database = yield* Effect.acquireRelease(
        Effect.sync(makeSessionTestDatabase),
        (db) =>
          Effect.sync(() => {
            db.close();
          }),
      );
      const entries = [pin("research"), pin("writer")] as const;
      const resolver = yield* AgentDefinitionResolver;
      yield* Effect.forEach(
        entries,
        (entry) =>
          Effect.gen(function* () {
            const snapshot = yield* resolver.resolve(entry.reference);
            yield* Effect.sync(() => {
              const parameters = {
                commandId: `command_${entry.reference.key}`,
                definitionRef: entry.reference,
                expectedRevision: "0" as const,
                workspaceId: "workspace_01",
              };
              const input = {
                actorId: "actor_local_user",
                definitionSnapshot: snapshot,
                parameters,
                requestDigest: sessionCreateRequestDigest(parameters),
              };
              const created = createSession(
                database,
                input,
                sessionTestRecordedAt,
              );
              expect(created.session.agentDefinitionRef).toEqual(
                entry.reference,
              );
              expect(
                showSession(database, created.session.id).session,
              ).toMatchObject(created.session);
              expect(
                readDefinitionSnapshot(database, created.session.id),
              ).toEqual(snapshot);
              expect(created.session).not.toHaveProperty("definition");
              expect(
                listSessionEvents(database, {
                  afterSessionCursor: "0",
                  limit: 10,
                  sessionId: created.session.id,
                }).items[0]?.payload,
              ).toMatchObject({ agentDefinitionRef: entry.reference });
              expect(
                createSession(
                  database,
                  {
                    actorId: input.actorId,
                    parameters,
                    requestDigest: input.requestDigest,
                  },
                  sessionTestRecordedAt,
                ),
              ).toEqual({ ...created, delivery: "duplicate" });
              expect(() =>
                database
                  .prepare(
                    "UPDATE session_agent_definitions SET snapshot_json = '{}' WHERE session_id = ?",
                  )
                  .run(created.session.id),
              ).toThrow();
              expect(() =>
                database
                  .prepare(
                    "DELETE FROM session_agent_definitions WHERE session_id = ?",
                  )
                  .run(created.session.id),
              ).toThrow();
              expect(() =>
                startSession(
                  database,
                  {
                    actorId: input.actorId,
                    parameters: {
                      commandId: `start_${entry.reference.key}`,
                      expectedRevision: "1",
                      sessionId: created.session.id,
                    },
                    requestDigest: "start",
                  },
                  sessionTestRecordedAt,
                ),
              ).toThrow(
                expect.objectContaining({ code: "command_not_implemented" }),
              );
              const conflicting = {
                ...parameters,
                definitionRef: pin("other").reference,
              };
              expect(() =>
                createSession(
                  database,
                  {
                    ...input,
                    parameters: conflicting,
                    requestDigest: sessionCreateRequestDigest(conflicting),
                  },
                  sessionTestRecordedAt,
                ),
              ).toThrow();
            });
          }),
        { discard: true },
      );
      yield* Effect.sync(() => {
        database.exec(
          "CREATE TRIGGER reject_bound_event BEFORE INSERT ON domain_events BEGIN SELECT RAISE(ABORT, 'fixture'); END",
        );
      });
      const snapshot = yield* resolver.resolve(entries[0].reference);
      yield* Effect.sync(() => {
        const parameters = {
          commandId: "rollback",
          definitionRef: snapshot.reference,
          expectedRevision: "0" as const,
          workspaceId: "workspace_01",
        };
        expect(() =>
          createSession(
            database,
            {
              actorId: "actor_local_user",
              definitionSnapshot: snapshot,
              parameters,
              requestDigest: sessionCreateRequestDigest(parameters),
            },
            sessionTestRecordedAt,
          ),
        ).toThrow();
        [
          "sessions",
          "session_agent_definitions",
          "session_mailboxes",
          "command_receipts",
        ].forEach((table) => {
          expect(
            database.prepare(`SELECT count(*) AS n FROM ${table}`).get(),
          ).toEqual({ n: 2 });
        });
        expect(
          database.prepare("SELECT count(*) AS n FROM domain_events").get(),
        ).toEqual({ n: 6 });
        expect(
          database
            .prepare("SELECT count(*) AS n FROM session_runtime_activations")
            .get(),
        ).toEqual({ n: 0 });
      });
    }).pipe(
      Effect.provide(
        AgentDefinitionResolver.layer([pin("research"), pin("writer")]),
      ),
      Effect.scoped,
    ),
);
