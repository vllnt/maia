import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import { Effect } from "effect";
import { describe, expect } from "vitest";

import { RepositoryInspector } from "../../../project-workspace/repository/index.js";
import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";
import type { ResolvedProfilePaths } from "../../../runtime/index.js";
import {
  nodeDatabaseInternals,
  type NodeDatabaseResource,
} from "../../../storage/database/index.js";
import {
  seedSessionTestWorkspace,
  sessionTestRecordedAt,
} from "../../../testing/database/index.js";
import {
  executeChildSessionRequest,
  executeSessionRequest,
} from "../requests/index.js";

import { showSessionWithWorktree } from "./held.js";

const OPERATOR = {
  actorId: "actor_local_user",
  principal: { id: "actor_local_user", kind: "person" },
} as const;

const temporaryPaths = Effect.acquireRelease(
  Effect.promise(() => mkdtemp(join(tmpdir(), "maia-held-"))),
  (root) => Effect.promise(() => rm(root, { force: true, recursive: true })),
).pipe(
  Effect.map((root): ResolvedProfilePaths => ({
    connectionDescriptorPath: join(root, "connection.json"),
    credentialPath: join(root, "auth.token"),
    databasePath: join(root, "maia.sqlite"),
    endpointAddress: join(root, "node.sock"),
    lockPath: join(root, "instance.lock"),
    observabilityPath: join(root, "events.ndjson"),
    profile: "test",
    runtimeDirectory: root,
    stateDirectory: root,
    transport: "unix",
  })),
);

const withRaw = (path: string, use: (raw: DatabaseSync) => void) =>
  Effect.sync(() => {
    const raw = new DatabaseSync(path);
    try {
      use(raw);
    } finally {
      raw.close();
    }
  });

/** A Node database with one running Session that claimed one board task of its Workspace. */
const holdingNode = Effect.gen(function* () {
  const paths = yield* temporaryPaths;
  const database = yield* Effect.acquireRelease(
    nodeDatabaseInternals.acquireAtVersion(
      paths,
      nodeDatabaseInternals.latestSchemaVersion,
    ),
    (acquired) => Effect.orDie(acquired.release),
  );
  yield* withRaw(paths.databasePath, (raw) => {
    seedSessionTestWorkspace(raw, {
      projectId: "project_01",
      revision: 1n,
      workspaceId: "workspace_01",
    });
    raw
      .prepare(
        `INSERT INTO sessions(session_id, workspace_id, workspace_revision, runtime, profile, state, revision, created_at, updated_at)
         VALUES ('session_01', 'workspace_01', 1, 'pi', 'pi-rpc', 'running', 1, ?, ?)`,
      )
      .run(sessionTestRecordedAt, sessionTestRecordedAt);
  });
  const created = yield* database.board.mutate(OPERATOR, {
    method: "board.task.create",
    parameters: {
      commandId: "command_held_create",
      path: "dev",
      text: "Fix the login.\nDetails.",
      workspaceId: "workspace_01",
    },
  });
  if (created.method !== "board.task.create")
    return yield* Effect.die("board.task.create");
  yield* database.board.mutate(
    {
      ...OPERATOR,
      actorId: "actor_session_01",
      session: {
        agent: "worker",
        sessionId: "session_01",
        workspaceId: "workspace_01",
      },
    },
    {
      method: "board.task.claim",
      parameters: {
        commandId: "command_held_claim",
        expectedRevision: created.task.revision,
        taskId: created.task.id,
      },
    },
  );
  return {
    database,
    databasePath: paths.databasePath,
    taskId: created.task.id,
  };
});

const unused = () => {
  throw new Error("A Session read inspects no repository.");
};

const services = (database: NodeDatabaseResource) => ({
  database,
  inspector: RepositoryInspector.of({ inspect: unused, revalidate: unused }),
  runtime: { maiaVersion: "0.0.0-test", runtimeDirectory: "/tmp" },
});

const request = (
  database: NodeDatabaseResource,
  payload: Parameters<typeof executeSessionRequest>[1],
) => executeSessionRequest(services(database), payload);

const heldOf = (session: {
  readonly heldTaskCount?: number;
  readonly heldTasks?: readonly { readonly id: string }[];
}) => ({
  count: session.heldTaskCount,
  ids: session.heldTasks?.map((task) => task.id),
});

describe("the board tasks a Session holds", () => {
  it.live("are on session.show, session.list and session.wait only", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { database, taskId } = yield* holdingNode;
        const held = { count: 1, ids: [taskId] };
        const shown = yield* request(database, {
          method: "session.show",
          parameters: { sessionId: "session_01" },
        });
        const listed = yield* request(database, {
          method: "session.list",
          parameters: { projectId: "project_01" },
        });
        const waited = yield* request(database, {
          method: "session.wait",
          parameters: {
            sessionId: "session_01",
            states: ["running"],
            waitMilliseconds: 1000,
          },
        });
        expect([
          shown.method === "session.show" && heldOf(shown.session),
          ...(listed.method === "session.list" ? listed.items.map(heldOf) : []),
          waited.method === "session.wait" && heldOf(waited.session),
        ]).toEqual([held, held, held]);
        const stored = yield* database.showSession("session_01");
        expect(heldOf(stored.session)).toEqual({
          count: undefined,
          ids: undefined,
        });
      }),
    ),
  );

  it.live("are on a parent's session.show of its child", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { database, taskId } = yield* holdingNode;
        const shown = yield* executeChildSessionRequest(
          services(database),
          { method: "session.show", parameters: { sessionId: "session_01" } },
          "actor_session_parent",
        );
        expect(
          shown.method === "session.show" && heldOf(shown.session),
        ).toEqual({ count: 1, ids: [taskId] });
      }),
    ),
  );

  it.live(
    "are not read by the shared Session reads every internal caller uses",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { database, databasePath } = yield* holdingNode;
          yield* withRaw(databasePath, (raw) => {
            raw.exec("ALTER TABLE board_tasks RENAME TO board_tasks_unread");
          });
          const shown = yield* database.showSession("session_01");
          const listed = yield* database.listSessions(
            { projectId: "project_01" },
            { now: sessionTestRecordedAt, stalledSessionIds: [] },
          );
          expect([
            shown.session.id,
            ...listed.items.map(({ id }) => id),
          ]).toEqual(["session_01", "session_01"]);
          const projected = yield* Effect.flip(
            request(database, {
              method: "session.show",
              parameters: { sessionId: "session_01" },
            }),
          );
          expect(projected.code).toBe("storage_failed");
        }),
      ),
  );

  it.live(
    "omits optional contextBreakdown when its read fails on an opted-in show",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { database } = yield* holdingNode;
          const shown = yield* showSessionWithWorktree(
            {
              database,
              readContextBreakdown: () =>
                Effect.fail(makeNodeRuntimeError("storage_corrupt", "boom")),
            },
            { includeContextBreakdown: true, sessionId: "session_01" },
          );
          expect(shown.session.id).toBe("session_01");
          expect(shown.contextBreakdown).toBeUndefined();
        }),
      ),
  );
});
