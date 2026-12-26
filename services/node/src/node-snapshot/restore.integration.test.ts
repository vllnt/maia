import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { it as effectIt } from "@effect/vitest";
import { EXECUTOR_IDS } from "@maiaos/protocol";
import { Effect } from "effect";
import { describe, expect } from "vitest";

import { openApproval } from "../approval/index.js";
import type { BoardStore } from "../board/index.js";
import { postInboxItem } from "../inbox/index.js";
import type { ResolvedProfilePaths } from "../runtime/index.js";
import { listSessionEvents, stopSession } from "../session/storage/index.js";
import { sessionLifecycleRequestDigest } from "../session/storage/record/index.js";
import {
  claimNextQueuedTurn,
  sendTurn,
  turnSendRequestDigest,
} from "../session/turn/storage/index.js";
import { nodeDatabaseInternals } from "../storage/database/index.js";
import {
  claimLiveTerminalMutationDispatch,
  markLiveTerminalMutationAttempted,
  recordLiveTerminalProcessSettlement,
  recoverLiveTerminalAuthorityAfterNodeRestart,
} from "../terminal/storage/live/index.js";
import { seedSessionTestWorkspace } from "../testing/database/index.js";
import {
  prepareLiveTerminalOperation,
  seedRunningLiveTerminal,
} from "../testing/processes/index.js";
import { makeReadySession } from "../testing/seeds/index.js";
import { scopedDirectory } from "../testing/storage/index.js";

import {
  executeNodeSnapshotRequest,
  type NodeSnapshotRequestServices,
} from "./request.js";

const actorId = "actor_local_user";
const at = "2026-08-10T08:01:00.000Z";

/** One Node's files under its own root: database, state, runtime and credential. */
const pathsIn = (root: string): ResolvedProfilePaths => {
  mkdirSync(join(root, "state"), { recursive: true });
  return {
    connectionDescriptorPath: join(root, "connection.json"),
    credentialPath: join(root, "auth.token"),
    databasePath: join(root, "state", "maia.sqlite"),
    endpointAddress: join(root, "node.sock"),
    lockPath: join(root, "instance.lock"),
    observabilityPath: join(root, "events.ndjson"),
    profile: "test",
    runtimeDirectory: root,
    stateDirectory: join(root, "state"),
    transport: "unix",
  };
};

const withRaw = <TValue>(
  path: string,
  use: (database: DatabaseSync) => TValue,
): TValue => {
  const database = new DatabaseSync(path);
  try {
    return use(database);
  } finally {
    database.close();
  }
};

const count = (database: DatabaseSync, sql: string): number =>
  Number(database.prepare(sql).get()?.value);

/**
 * Node A's state: a running Session whose turn waits on an open approval, a
 * stopped Session and a must-read inbox item.
 */
const seedNodeA = (database: DatabaseSync) => {
  seedSessionTestWorkspace(database, {
    projectId: "project_01",
    revision: 2n,
    workspaceId: "workspace_01",
  });
  const running = makeReadySession(database);
  const parameters = {
    commandId: "command_restore_work",
    expectedRevision: "3",
    input: { text: "Refactor the parser.", type: "text" },
    sessionId: running,
  } as const;
  const { turn } = sendTurn(
    database,
    { actorId, parameters, requestDigest: turnSendRequestDigest(parameters) },
    at,
  );
  claimNextQueuedTurn(database, running, at);
  const queued = {
    ...parameters,
    commandId: "command_restore_queued",
    expectedRevision: String(
      database
        .prepare("SELECT revision AS value FROM sessions WHERE session_id = ?")
        .get(running)?.value,
    ),
    input: { text: "Then add tests.", type: "text" },
  } as const;
  sendTurn(
    database,
    {
      actorId,
      parameters: queued,
      requestDigest: turnSendRequestDigest(queued),
    },
    at,
  );
  openApproval(
    database,
    {
      approvalId: "approval_restore_01",
      executor: EXECUTOR_IDS.maiaAgent,
      forSessionOffered: false,
      kind: "command",
      reason: undefined,
      sessionId: running,
      summary: "git push origin feature",
      turnId: turn.id,
      workspaceId: "workspace_01",
    },
    { expiresAt: "2099-01-01T00:00:00.000Z", now: at },
  );
  const stopped = makeReadySession(database, "_stopped");
  const stop = {
    commandId: "command_restore_stop",
    expectedRevision: "3",
    sessionId: stopped,
  } as const;
  stopSession(
    database,
    {
      actorId,
      parameters: stop,
      requestDigest: sessionLifecycleRequestDigest("session.stop", stop),
    },
    at,
  );
  postInboxItem(
    database,
    {
      kind: "must_read",
      markdown: "Read me after the restore.",
      principalId: actorId,
      sessionId: stopped,
      title: "Restore note",
    },
    at,
  );
  seedLiveTerminals(database);
  return { running, stopped };
};

/**
 * Three live Terminals a hot snapshot can hold: one disconnected by an
 * earlier restart, one whose process ended while a native resize was in
 * flight, and one still running.
 */
const seedLiveTerminals = (database: DatabaseSync) => {
  seedRunningLiveTerminal(database, "terminal_restore_disconnected");
  recoverLiveTerminalAuthorityAfterNodeRestart(database, at);
  const ended = "terminal_restore_ended";
  seedRunningLiveTerminal(database, ended);
  prepareLiveTerminalOperation(database, ended, "terminal.session.resize");
  const identity = {
    commandId: `command_terminal.session.resize_${ended}`,
    effectPhase: "native-effect",
    generation: 1,
    mutationSequence: 2,
    nativeOperationSequence: 2,
    recordedAt: at,
    terminalId: ended,
  } as const;
  claimLiveTerminalMutationDispatch(database, identity);
  markLiveTerminalMutationAttempted(database, identity);
  recordLiveTerminalProcessSettlement(database, {
    cleanup: "unknown",
    exit: { failed: true },
    generation: 1,
    recordedAt: at,
    terminalId: ended,
  });
  seedRunningLiveTerminal(database, "terminal_restore_running");
};

const acquire = (paths: ResolvedProfilePaths) =>
  nodeDatabaseInternals.acquireAtVersion(
    paths,
    nodeDatabaseInternals.latestSchemaVersion,
  );

const servicesOf = (
  database: NodeSnapshotRequestServices["database"],
): NodeSnapshotRequestServices => ({
  database,
  maiaVersion: "0.1.0-test",
  profile: "test",
});

const boardOperator = {
  actorId,
  principal: { id: actorId, kind: "person" },
} as const;

/** A task the operator creates on Workspace `workspace_01`'s board. */
const createTask = (board: BoardStore, commandId: string, text: string) =>
  Effect.map(
    board.mutate(boardOperator, {
      method: "board.task.create",
      parameters: { commandId, path: "dev", text, workspaceId: "workspace_01" },
    }),
    (result) => {
      if (result.method !== "board.task.create")
        throw new TypeError("expected a created task");
      return result.task;
    },
  );

/** The tasks of Workspace `workspace_01`, as the Node's `board.task.list` reads them. */
const listTasks = (board: BoardStore) =>
  Effect.map(
    board.read(boardOperator, {
      method: "board.task.list",
      parameters: { workspaceId: "workspace_01" },
    }),
    (result) => {
      if (result.method !== "board.task.list")
        throw new TypeError("expected a task list");
      return result;
    },
  );

describe("Node snapshot restore onto a fresh Node (IR-6)", () => {
  effectIt.effect(
    "restores Node A's Sessions, approval and inbox onto Node B, stopped, with 0 turns replayed",
    () =>
      Effect.gen(function* () {
        const root = yield* scopedDirectory;
        const pathsA = pathsIn(join(root, "a"));
        const pathsB = pathsIn(join(root, "b"));
        const path = join(root, "node-a.maia-snapshot");

        const nodeA = yield* acquire(pathsA);
        const seeded = withRaw(pathsA.databasePath, seedNodeA);
        const created = yield* executeNodeSnapshotRequest(servicesOf(nodeA), {
          method: "node.snapshot.create",
          parameters: { path },
        });
        if (created.method !== "node.snapshot.create")
          throw new TypeError("expected a create result");
        const inboxA = withRaw(pathsA.databasePath, (database) =>
          count(database, "SELECT count(*) AS value FROM inbox_items"),
        );
        yield* nodeA.release;

        const nodeB = yield* acquire(pathsB);
        const previewed = yield* executeNodeSnapshotRequest(servicesOf(nodeB), {
          method: "node.snapshot.restore.preview",
          parameters: { commandId: "command_restore_b", path },
        });
        if (previewed.method !== "node.snapshot.restore.preview")
          throw new TypeError("expected a preview");
        expect(previewed.liveSessions).toEqual([]);
        expect(previewed.digest).toBe(created.manifest.payload.digest);
        const { commandId, digest, inputDigest, proof, revision, validUntil } =
          previewed;
        const parameters = {
          commandId,
          digest,
          inputDigest,
          path,
          proof,
          revision,
          validUntil,
        };
        const confirmed = yield* executeNodeSnapshotRequest(servicesOf(nodeB), {
          method: "node.snapshot.restore.confirm",
          parameters,
        });
        expect(confirmed).toMatchObject({
          digest: created.manifest.payload.digest,
          replayed: false,
          state: "staged",
        });
        expect(confirmed).not.toHaveProperty("replaced");
        yield* nodeB.release;

        const restarted = yield* acquire(pathsB);
        const replay = yield* executeNodeSnapshotRequest(
          servicesOf(restarted),
          {
            method: "node.snapshot.restore.confirm",
            parameters,
          },
        );
        expect(replay).toMatchObject({
          digest: created.manifest.payload.digest,
          replayed: true,
          state: "applied",
        });
        if (replay.method !== "node.snapshot.restore.confirm")
          throw new TypeError("expected a confirm result");
        expect(replay.receiptId).toBe(
          confirmed.method === "node.snapshot.restore.confirm"
            ? confirmed.receiptId
            : undefined,
        );
        yield* restarted.resumeCutSessions({ limit: 3 });

        const history = (sessionId: string) =>
          withRaw(pathsB.databasePath, (database) =>
            listSessionEvents(database, {
              afterSessionCursor: "0",
              limit: 32,
              sessionId,
            }).items.map(({ eventType, payload }) => ({ eventType, payload })),
          );
        expect(history(seeded.running).slice(-3)).toEqual([
          expect.objectContaining({ eventType: "turn.failed" }),
          expect.objectContaining({ eventType: "turn.failed" }),
          { eventType: "session.stopped", payload: { reason: "restored" } },
        ]);
        expect(history(seeded.stopped).at(-1)).toEqual({
          eventType: "session.stopped",
          payload: {},
        });

        withRaw(pathsB.databasePath, (database) => {
          expect(
            database
              .prepare(
                "SELECT session_id AS id, state FROM sessions ORDER BY sequence",
              )
              .all(),
          ).toEqual([
            { id: seeded.running, state: "stopped" },
            { id: seeded.stopped, state: "stopped" },
          ]);
          expect(
            database
              .prepare(
                "SELECT approval_id AS id, status FROM session_approvals",
              )
              .all(),
          ).toEqual([{ id: "approval_restore_01", status: "pending" }]);
          expect(
            database
              .prepare(
                `SELECT terminal_id AS id, state, cleanup_reason AS reason
                 FROM terminal_live_sessions ORDER BY terminal_id`,
              )
              .all(),
          ).toEqual([
            {
              id: "terminal_restore_disconnected",
              reason: "node_restarted",
              state: "disconnected",
            },
            {
              id: "terminal_restore_ended",
              reason: "host_failed",
              state: "disconnected",
            },
            {
              id: "terminal_restore_running",
              reason: "node_restarted",
              state: "disconnected",
            },
          ]);
          expect(
            database
              .prepare(
                `SELECT dispatch_state AS state, unknown_reason AS reason
                 FROM terminal_live_mutations
                 WHERE method = 'terminal.session.resize'`,
              )
              .all(),
          ).toEqual([{ reason: "node_restarted", state: "outcome_unknown" }]);
          expect(
            count(database, "SELECT count(*) AS value FROM inbox_items"),
          ).toBe(inboxA);
          expect(
            count(
              database,
              "SELECT count(*) AS value FROM command_receipts WHERE actor_id = 'node'",
            ),
          ).toBe(0);
          expect(
            count(
              database,
              "SELECT count(*) AS value FROM command_receipts WHERE method = 'node.snapshot.restore.confirm'",
            ),
          ).toBe(1);
        });
        yield* restarted.release;
      }).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer)),
    120_000,
  );

  effectIt.effect(
    "restores Node A's board tasks onto Node B: board.task.list reads the same ids, titles, states and revisions",
    () =>
      Effect.gen(function* () {
        const root = yield* scopedDirectory;
        const pathsA = pathsIn(join(root, "a"));
        const pathsB = pathsIn(join(root, "b"));
        const path = join(root, "node-a.maia-snapshot");

        const nodeA = yield* acquire(pathsA);
        withRaw(pathsA.databasePath, (database) => {
          seedSessionTestWorkspace(database, {
            projectId: "project_01",
            revision: 2n,
            workspaceId: "workspace_01",
          });
        });
        const open = yield* createTask(
          nodeA.board,
          "command_restore_board_open",
          "Fix the login.",
        );
        const dropped = yield* createTask(
          nodeA.board,
          "command_restore_board_dropped",
          "Drop the legacy login.",
        );
        yield* nodeA.board.mutate(boardOperator, {
          method: "board.task.cancel",
          parameters: {
            commandId: "command_restore_board_cancel",
            expectedRevision: dropped.revision,
            taskId: dropped.id,
          },
        });
        const listedOnA = yield* listTasks(nodeA.board);
        expect(
          listedOnA.items.map(({ id, revision, state, title }) => ({
            id,
            revision,
            state,
            title,
          })),
        ).toEqual([
          {
            id: open.id,
            revision: "1",
            state: "ready",
            title: "Fix the login.",
          },
          {
            id: dropped.id,
            revision: "2",
            state: "cancelled",
            title: "Drop the legacy login.",
          },
        ]);
        yield* executeNodeSnapshotRequest(servicesOf(nodeA), {
          method: "node.snapshot.create",
          parameters: { path },
        });
        yield* nodeA.release;

        const nodeB = yield* acquire(pathsB);
        expect((yield* listTasks(nodeB.board)).items).toEqual([]);
        const previewed = yield* executeNodeSnapshotRequest(servicesOf(nodeB), {
          method: "node.snapshot.restore.preview",
          parameters: { commandId: "command_restore_board_b", path },
        });
        if (previewed.method !== "node.snapshot.restore.preview")
          throw new TypeError("expected a preview");
        const { commandId, digest, inputDigest, proof, revision, validUntil } =
          previewed;
        yield* executeNodeSnapshotRequest(servicesOf(nodeB), {
          method: "node.snapshot.restore.confirm",
          parameters: {
            commandId,
            digest,
            inputDigest,
            path,
            proof,
            revision,
            validUntil,
          },
        });
        yield* nodeB.release;

        const restarted = yield* acquire(pathsB);
        expect(yield* listTasks(restarted.board)).toEqual(listedOnA);
        yield* restarted.release;
      }).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer)),
    120_000,
  );
});
