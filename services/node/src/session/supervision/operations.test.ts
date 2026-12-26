import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import type { SessionSpawnRecordParameters } from "@maiaos/protocol";
import { Effect, Semaphore } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../../storage/schema/index.js";
import { seedSessionTestWorkspace } from "../../testing/database/index.js";

import {
  executeSupervisionRequest,
  makeSupervisionDatabaseOperations,
} from "./operations.js";

const actorId = "actor_local_user";
const startedAt = "2026-11-26T10:00:00.000Z";
const deadlineAt = "2026-11-26T10:00:12.000Z";

const open = (path: string): DatabaseSync => {
  const database = new DatabaseSync(path);
  configureDatabase(database);
  applyMigrations(database, LATEST_SCHEMA_VERSION, startedAt);
  return database;
};

/** Registers `name` on this Node in `state`, as `node install` and `node register` leave it. */
const register = (database: DatabaseSync, name: string, state: string) =>
  database
    .prepare(
      `INSERT INTO remote_nodes(name, host, root, profile, state, revision,
         job_command_id, record_json, created_at, updated_at)
       VALUES (?, ?, '/home/u/.maia', 'default', ?, 1, 'command_install', '{}', ?, ?)
       ON CONFLICT(name) DO UPDATE SET state = excluded.state`,
    )
    .run(name, `u@${name}.example.com`, state, startedAt, startedAt);

/** The parent's Node: a store with the parent, one Session of its own, and the ready Node `worker`. */
const parentNode = (path = ":memory:") =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse(startedAt));
    const database = open(path);
    seedSessionTestWorkspace(database, {
      projectId: "project_01",
      revision: 1n,
      workspaceId: "workspace_01",
    });
    database
      .prepare(
        `INSERT INTO sessions(session_id, workspace_id, workspace_revision, runtime,
           profile, state, revision, created_at, updated_at)
         VALUES ('session_parent', 'workspace_01', 1, 'pi', 'pi-rpc', 'stopped', 2, ?, ?),
                ('session_local', 'workspace_01', 1, 'pi', 'pi-rpc', 'idle', 1, ?, ?)`,
      )
      .run(startedAt, startedAt, startedAt, startedAt);
    register(database, "worker", "ready");
    return yield* reopen(database);
  });

const reopen = (database: DatabaseSync) =>
  Effect.map(Semaphore.make(1), (semaphore) => ({
    database,
    operations: makeSupervisionDatabaseOperations({ database, semaphore }),
  }));

type Node = Effect.Success<ReturnType<typeof reopen>>;

const base = {
  childSessionId: "session_child",
  node: "worker",
  parentSessionId: "session_parent",
} as const;

let commands = 0;
const record = (
  { operations }: Node,
  fields: Partial<SessionSpawnRecordParameters> &
    Pick<SessionSpawnRecordParameters, "outcome">,
) =>
  operations.recordRemoteChild(actorId, {
    ...base,
    commandId: `command_record_${String((commands += 1))}`,
    ...fields,
  });

const listed = ({ operations }: Node) =>
  operations.listRemoteChildren("session_parent");

const refusal = <
  TValue,
  TError extends { readonly code: string },
  TRequirements,
>(
  effect: Effect.Effect<TValue, TError, TRequirements>,
) => Effect.map(Effect.flip(effect), ({ code }) => code);

const eventTypes = (database: DatabaseSync) =>
  database
    .prepare(
      "SELECT event_type AS type FROM domain_events WHERE aggregate_type = 'session-child' ORDER BY aggregate_sequence",
    )
    .all()
    .map((row) => row.type);

describe("children on other Nodes (D-SPAWN)", () => {
  it.effect(
    "links a child, marks it orphaned at the deadline with its instant and never a stopped state, and lists it",
    () =>
      Effect.gen(function* () {
        const node = yield* parentNode();
        const linked = yield* record(node, {
          outcome: "linked",
          state: "idle",
        });
        expect(linked.child).toEqual({
          linkedAt: startedAt,
          node: "worker",
          observedState: "idle",
          sessionId: "session_child",
          state: "linked",
        });
        expect(linked.receipt.target).toEqual({
          id: "session_child",
          type: "session-child",
        });
        yield* TestClock.setTime(Date.parse(deadlineAt));
        const orphaned = yield* record(node, { outcome: "orphaned" });
        expect(orphaned.child).toEqual({
          linkedAt: startedAt,
          node: "worker",
          observedState: "idle",
          orphanedAt: deadlineAt,
          sessionId: "session_child",
          state: "orphaned",
        });
        expect(yield* listed(node)).toEqual([orphaned.child]);
        expect(eventTypes(node.database)).toEqual([
          "session.child.linked",
          "session.child.orphaned",
        ]);
      }),
  );

  it.effect(
    "marks a child on a Node this Node cannot read, so its parent takes no wakes, until that Node is ready here",
    () =>
      Effect.gen(function* () {
        const node = yield* parentNode();
        const linked = yield* record(node, {
          node: "laptop",
          outcome: "linked",
        });
        expect(linked.child).toMatchObject({
          node: "laptop",
          state: "linked",
          unreachable: true,
        });
        register(node.database, "laptop", "installing");
        expect(yield* listed(node)).toMatchObject([{ unreachable: true }]);
        register(node.database, "laptop", "ready");
        expect(yield* listed(node)).toEqual([
          {
            linkedAt: startedAt,
            node: "laptop",
            sessionId: "session_child",
            state: "linked",
          },
        ]);
      }),
  );

  it.effect(
    "keeps the first orphan instant when a second cancel finds the Node silent again",
    () =>
      Effect.gen(function* () {
        const node = yield* parentNode();
        yield* record(node, { outcome: "linked" });
        yield* TestClock.setTime(Date.parse(deadlineAt));
        yield* record(node, { outcome: "orphaned" });
        yield* TestClock.adjust("1 minute");
        const again = yield* record(node, { outcome: "orphaned" });
        expect(again.child.orphanedAt).toBe(deadlineAt);
      }),
  );

  it.effect(
    "clears an orphan only with an ended state its Node reported, and refuses a child still live there",
    () =>
      Effect.gen(function* () {
        const node = yield* parentNode();
        yield* record(node, { outcome: "linked", state: "running" });
        expect(
          yield* refusal(
            record(node, { outcome: "reconciled", state: "stopped" }),
          ),
        ).toBe("storage_conflict");
        yield* record(node, { outcome: "orphaned" });
        expect(
          yield* refusal(
            record(node, { outcome: "reconciled", state: "running" }),
          ),
        ).toBe("storage_conflict");
        expect((yield* listed(node))[0]?.state).toBe("orphaned");
        const reconciled = yield* record(node, {
          outcome: "reconciled",
          state: "stopped",
        });
        expect(reconciled.child).toEqual({
          linkedAt: startedAt,
          node: "worker",
          observedState: "stopped",
          sessionId: "session_child",
          state: "linked",
        });
      }),
  );

  it.effect(
    "refuses a link to a parent it does not hold, a child it holds, another parent's child and an orphan",
    () =>
      Effect.gen(function* () {
        const node = yield* parentNode();
        expect(
          yield* refusal(
            record(node, {
              outcome: "linked",
              parentSessionId: "session_absent",
            }),
          ),
        ).toBe("resource_not_found");
        expect(
          yield* refusal(
            record(node, {
              childSessionId: "session_local",
              outcome: "linked",
            }),
          ),
        ).toBe("storage_conflict");
        expect(yield* refusal(record(node, { outcome: "orphaned" }))).toBe(
          "resource_not_found",
        );
        yield* record(node, { outcome: "linked" });
        expect(
          yield* refusal(record(node, { node: "other", outcome: "orphaned" })),
        ).toBe("storage_conflict");
        yield* record(node, { outcome: "orphaned" });
        expect(yield* refusal(record(node, { outcome: "linked" }))).toBe(
          "storage_conflict",
        );
      }),
  );

  it.effect("returns the first receipt for a repeated command ID", () =>
    Effect.gen(function* () {
      const node = yield* parentNode();
      const parameters = {
        ...base,
        commandId: "command_link",
        outcome: "linked",
      } as const;
      const first = yield* node.operations.recordRemoteChild(
        actorId,
        parameters,
      );
      const again = yield* node.operations.recordRemoteChild(
        actorId,
        parameters,
      );
      expect([first.delivery, again.delivery]).toEqual(["new", "duplicate"]);
      expect(again.receipt).toEqual(first.receipt);
      expect(again.child).toEqual(first.child);
      expect(eventTypes(node.database)).toEqual(["session.child.linked"]);
    }),
  );

  it.effect("keeps an orphan across a restart of the parent's Node", () =>
    Effect.gen(function* () {
      const path = join(
        mkdtempSync(join(tmpdir(), "maia-d-spawn-")),
        "node.sqlite",
      );
      const before = yield* parentNode(path);
      yield* record(before, { outcome: "linked" });
      yield* TestClock.setTime(Date.parse(deadlineAt));
      yield* record(before, { outcome: "orphaned" });
      before.database.close();
      const after = yield* reopen(open(path));
      expect(yield* listed(after)).toEqual([
        {
          linkedAt: startedAt,
          node: "worker",
          orphanedAt: deadlineAt,
          sessionId: "session_child",
          state: "orphaned",
        },
      ]);
      after.database.close();
    }),
  );

  it.effect("refuses a record from an Invocation attachment", () =>
    Effect.gen(function* () {
      const node = yield* parentNode();
      yield* record(node, { outcome: "linked" });
      expect(
        yield* refusal(
          executeSupervisionRequest(
            node.operations,
            {
              method: "session.spawn.record",
              parameters: {
                ...base,
                commandId: "command_agent",
                outcome: "reconciled",
                state: "stopped",
              },
            },
            new Uint8Array(32),
          ),
        ),
      ).toBe("authentication_failed");
      expect((yield* listed(node))[0]?.state).toBe("linked");
    }),
  );
});
