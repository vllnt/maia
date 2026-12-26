import type { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import { Effect, Semaphore } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { makeProjectWorkspaceDatabaseOperations } from "../../../project-workspace/index.js";
import { makeSessionTestDatabase } from "../../../testing/database/index.js";
import { makeReadySession } from "../../../testing/seeds/index.js";
import {
  claimQueuedSessionActivation,
  completeSessionActivation,
  createSession,
  sessionCreateRequestDigest,
  sessionStartRequestDigest,
  startSession,
} from "../../storage/index.js";
import {
  claimNextQueuedTurn,
  completeTurn,
  markTurnRunning,
} from "../../turn/storage/index.js";
import { PARENT_ARCHIVED_CODE } from "../storage/index.js";

import {
  AT,
  sender,
  settleChildTurn,
  turnsOf,
  wakesOf,
} from "./testing/application.js";

const makeReadyChild = (
  database: DatabaseSync,
  parentSessionId: string,
  suffix: string,
): string => {
  const createParameters = {
    commandId: `command_tree_create${suffix}`,
    expectedRevision: "0",
    workspaceId: "workspace_01",
  } as const;
  const sessionId = createSession(
    database,
    {
      actorId: "actor_local_user",
      parameters: createParameters,
      parentSessionId,
      requestDigest: sessionCreateRequestDigest(createParameters),
    },
    AT,
  ).session.id;
  const startParameters = {
    commandId: `command_tree_start${suffix}`,
    expectedRevision: "1",
    sessionId,
  } as const;
  startSession(
    database,
    {
      actorId: "actor_local_user",
      maximumActiveSessions: 64,
      parameters: startParameters,
      provider: {
        model: "openai-codex/gpt-5.5",
        poolId: "pool_default",
        providerId: "openai-codex",
      },
      requestDigest: sessionStartRequestDigest(startParameters),
    },
    AT,
  );
  claimQueuedSessionActivation(database, sessionId, AT);
  completeSessionActivation(
    database,
    {
      executableVersion: "0.147.0",
      runtimeSessionId: `runtime_session_tree${suffix}`,
      runtimeThreadId: `runtime_thread_tree${suffix}`,
      sessionId,
    },
    AT,
  );
  return sessionId;
};

const makeThreeLevelTree = () => {
  const database = makeSessionTestDatabase();
  const root = makeReadySession(database, "", { wakeOnChildSettle: true });
  const middle = makeReadyChild(database, root, "_mid");
  const leaf = makeReadyChild(database, middle, "_leaf");
  return { database, leaf, middle, root };
};

const completeQueuedTurn = (database: DatabaseSync, sessionId: string) => {
  const claimed = claimNextQueuedTurn(database, sessionId, AT);
  if (claimed === undefined) throw new Error("Expected a queued turn.");
  markTurnRunning(
    database,
    { runtimeTurnId: `runtime_bubble_${claimed.id}`, turnId: claimed.id },
    AT,
  );
  completeTurn(
    database,
    { responseText: "Handled wake.", turnId: claimed.id },
    AT,
  );
  return claimed.id;
};

describe("multi-hop durable parent wakes (depth 3 -> 2 -> 1)", () => {
  it.effect(
    "bubbles one hop at a time (depth 3 -> 2 -> 1) with idempotent replay of exactly one queued turn per hop",
    () =>
      Effect.gen(function* () {
        const { database, leaf, middle, root } = makeThreeLevelTree();
        const leafTurn = settleChildTurn(database, leaf, "completed");

        // Hop 1 (depth 3 -> 2): middle wakes once; root has no turns yet.
        yield* sender(database);
        yield* sender(database);
        const [middleWake] = turnsOf(database, middle);
        expect(turnsOf(database, middle)).toHaveLength(1);
        expect(middleWake?.text).toContain(`Child Session: ${leaf}`);
        expect(middleWake?.text).toContain(`Turn: ${leafTurn}`);
        expect(turnsOf(database, root)).toEqual([]);

        // Simulate crash between queueing middle's turn and recording delivery: replay queues no duplicate.
        database
          .prepare(
            "UPDATE trigger_fires SET outcome = 'pending', wake_turn_id = NULL WHERE session_id = ?",
          )
          .run(middle);
        yield* sender(database);
        yield* sender(database);
        expect(turnsOf(database, middle)).toEqual([middleWake]);
        expect(turnsOf(database, root)).toEqual([]);

        // Middle runs and settles its wake turn -> Hop 2 (depth 2 -> 1) wakes root once.
        const middleTurn = completeQueuedTurn(database, middle);
        yield* sender(database);
        yield* sender(database);
        const [rootWake] = turnsOf(database, root);
        expect(turnsOf(database, root)).toHaveLength(1);
        expect(rootWake?.text).toContain(`Child Session: ${middle}`);
        expect(rootWake?.text).toContain(`Turn: ${middleTurn}`);
        expect(rootWake?.text).not.toContain(`Turn: ${leafTurn}`);

        // Replay hop 2 after simulated crash between send and delivery mark: still one queued turn.
        database
          .prepare(
            "UPDATE trigger_fires SET outcome = 'pending', wake_turn_id = NULL WHERE session_id = ?",
          )
          .run(root);
        yield* sender(database);
        yield* sender(database);
        expect(turnsOf(database, root)).toEqual([rootWake]);
        database.close();
      }),
  );

  it.effect(
    "keeps a wake pending while the intermediate parent is stopped, then delivers and bubbles after resume",
    () =>
      Effect.gen(function* () {
        const { database, leaf, middle, root } = makeThreeLevelTree();
        database
          .prepare("UPDATE sessions SET state = 'stopped' WHERE session_id = ?")
          .run(middle);
        settleChildTurn(database, leaf, "completed");

        yield* sender(database);
        yield* sender(database);
        expect(turnsOf(database, middle)).toEqual([]);
        expect(wakesOf(database, middle).map(({ outcome }) => outcome)).toEqual(
          ["pending"],
        );
        expect(turnsOf(database, root)).toEqual([]);

        // Resuming the intermediate parent allows its pending wake to deliver and then bubble up.
        database
          .prepare("UPDATE sessions SET state = 'running' WHERE session_id = ?")
          .run(middle);
        yield* sender(database);
        expect(turnsOf(database, middle)).toHaveLength(1);
        expect(wakesOf(database, middle).map(({ outcome }) => outcome)).toEqual(
          ["delivered"],
        );

        completeQueuedTurn(database, middle);
        yield* sender(database);
        expect(turnsOf(database, root)).toHaveLength(1);
        database.close();
      }),
  );

  it.effect(
    "refuses a pending wake on an archived parent and refuses Project archive while a depth-3 descendant is live",
    () =>
      Effect.gen(function* () {
        const { database, leaf, middle, root } = makeThreeLevelTree();
        database
          .prepare(
            "UPDATE sessions SET state = 'stopped', archived_at = ? WHERE session_id = ?",
          )
          .run(AT, middle);
        database
          .prepare("UPDATE sessions SET state = 'stopped' WHERE session_id = ?")
          .run(root);
        settleChildTurn(database, leaf, "completed");

        yield* sender(database);
        expect(turnsOf(database, middle)).toEqual([]);
        expect(turnsOf(database, root)).toEqual([]);
        const fire = database
          .prepare(
            "SELECT outcome, refusal_code AS refusalCode FROM trigger_fires WHERE session_id = ?",
          )
          .get(middle);
        expect(fire).toEqual({
          outcome: "refused",
          refusalCode: PARENT_ARCHIVED_CODE,
        });

        // Leaf (depth 3) is still running, so archiving the Project refuses even though root and middle stopped.
        yield* TestClock.setTime(Date.parse("2026-08-10T08:01:00.000Z"));
        const projectOps = makeProjectWorkspaceDatabaseOperations(
          database,
          Semaphore.makeUnsafe(1),
        );
        const { project } = yield* projectOps.showProject("project_01");
        const projectArchiveRefusal = yield* Effect.flip(
          projectOps.executeProjectMetadataRequest("actor_local_user", {
            method: "project.archive.preview",
            parameters: {
              commandId: "command_archive_live_leaf",
              expectedRevision: project.revision,
              projectId: "project_01",
            },
          }),
        );
        expect(projectArchiveRefusal).toMatchObject({
          code: "storage_conflict",
          message: expect.stringContaining(leaf),
        });
        database.close();
      }),
  );

  it.effect(
    "leaves a child's wake on the original parent ID after a switch, with no implicit forwarding to the successor",
    () =>
      Effect.gen(function* () {
        const { database, leaf, middle } = makeThreeLevelTree();
        // Create a switched successor for middle (carrying fork-of/fork-path labels and wakeOnChildSettle).
        const createParameters = {
          commandId: "command_tree_create_mid_switched",
          expectedRevision: "0",
          labels: { "fork-of": middle, "fork-path": "switch" },
          wakeOnChildSettle: true,
          workspaceId: "workspace_01",
        } as const;
        const successor = createSession(
          database,
          {
            actorId: "actor_local_user",
            parameters: createParameters,
            requestDigest: sessionCreateRequestDigest(createParameters),
          },
          AT,
        ).session.id;
        const startParameters = {
          commandId: "command_tree_start_mid_switched",
          expectedRevision: "1",
          sessionId: successor,
        } as const;
        startSession(
          database,
          {
            actorId: "actor_local_user",
            maximumActiveSessions: 64,
            parameters: startParameters,
            provider: {
              model: "openai-codex/gpt-5.5",
              poolId: "pool_default",
              providerId: "openai-codex",
            },
            requestDigest: sessionStartRequestDigest(startParameters),
          },
          AT,
        );
        claimQueuedSessionActivation(database, successor, AT);
        completeSessionActivation(
          database,
          {
            executableVersion: "0.147.0",
            runtimeSessionId: "runtime_session_tree_mid_switched",
            runtimeThreadId: "runtime_thread_tree_mid_switched",
            sessionId: successor,
          },
          AT,
        );
        database
          .prepare("UPDATE sessions SET state = 'stopped' WHERE session_id = ?")
          .run(middle);

        settleChildTurn(database, leaf, "completed");
        yield* sender(database);
        yield* sender(database);

        // Wake stays pending on the original middle ID; successor receives nothing.
        expect(wakesOf(database, middle).map(({ outcome }) => outcome)).toEqual(
          ["pending"],
        );
        expect(turnsOf(database, successor)).toEqual([]);
        expect(wakesOf(database, successor)).toEqual([]);
        database.close();
      }),
  );
});
