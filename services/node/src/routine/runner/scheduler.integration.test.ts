import type { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import type {
  LocalNodeRequestPayload,
  LocalNodeSuccessResult,
} from "@maiaos/protocol";
import { Effect, Semaphore } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import {
  makeSessionTestDatabase,
  sessionTestRecordedAt,
} from "../../testing/database/index.js";
import {
  makeRoutineDatabaseOperations,
  type RoutineDatabaseOperations,
  type RoutineRequest,
} from "../index.js";

import { makeRoutineLauncher, type RoutineExecute } from "./launcher.js";
import { makeRoutineScheduler } from "./scheduler.js";

const START = "2026-10-03T10:00:00.000Z";
const actorId = "actor_local_user";
const targetId = "session_target";

/** A running Session of the routine's Project that no Agent owns. */
const insertTarget = (database: DatabaseSync): void => {
  database.exec("PRAGMA foreign_keys = OFF");
  database
    .prepare(
      `INSERT INTO sessions(session_id, workspace_id, workspace_revision, runtime,
         profile, state, revision, created_at, updated_at)
       VALUES (?, 'workspace_01', 1, 'pi', 'pi-rpc', 'running', 1, ?, ?)`,
    )
    .run(targetId, sessionTestRecordedAt, sessionTestRecordedAt);
  database.exec("PRAGMA foreign_keys = ON");
};

const send = (operations: RoutineDatabaseOperations, value: RoutineRequest) =>
  operations.executeRoutineRequest(actorId, value);

/** Creates a quarter-hour routine that targets the Session, through its preview and confirmation. */
const createTargeted = (operations: RoutineDatabaseOperations) =>
  Effect.gen(function* () {
    const body = {
      commandId: "command_routine_target",
      name: "Quarter hour",
      schedule: { expression: "*/15 * * * *", timezone: "UTC" },
      template: {
        mode: "continue",
        projectId: "project_01",
        prompt: "Check in.",
        sessionId: targetId,
      },
    } as const;
    const previewed = yield* send(operations, {
      method: "routine.create.preview",
      parameters: body,
    });
    if (previewed.method !== "routine.create.preview")
      return yield* Effect.die("preview");
    yield* send(operations, {
      method: "routine.create.confirm",
      parameters: {
        ...body,
        inputDigest: previewed.inputDigest,
        proof: previewed.proof,
      },
    });
  });

/** A Node whose Sessions run and take each turn; it records every request. */
const recordingNode = () => {
  const requests: LocalNodeRequestPayload[] = [];
  const execute: RoutineExecute = (_principal, request) => {
    requests.push(request);
    return Effect.succeed(
      (request.method === "turn.send"
        ? { method: request.method, turn: { id: "turn_target" } }
        : {
            method: request.method,
            session: { id: targetId, revision: "1", state: "running" },
          }) as LocalNodeSuccessResult,
    );
  };
  return { execute, requests };
};

/** A scheduler with the real launcher, on the test clock at START. */
const setup = Effect.gen(function* () {
  yield* TestClock.setTime(Date.parse(START));
  const database = makeSessionTestDatabase();
  insertTarget(database);
  const operations = makeRoutineDatabaseOperations(
    database,
    yield* Semaphore.make(1),
  );
  const node = recordingNode();
  const scheduler = yield* makeRoutineScheduler({
    launch: makeRoutineLauncher({
      attachSession: operations.attachRoutineFireSession,
      execute: node.execute,
      judgeFire: operations.judgeRoutineFire,
    }),
    stop: () => Effect.void,
    store: operations,
  });
  yield* createTargeted(operations);
  yield* Effect.forkChild(scheduler.run);
  return { database, node, scheduler };
});

const fires = (database: DatabaseSync) =>
  database
    .prepare(
      `SELECT outcome, COALESCE(reason, '') AS reason,
         COALESCE(session_id, '') AS sessionId FROM routine_fires ORDER BY sequence`,
    )
    .all();

describe("a routine that targets a Session", () => {
  it.effect(
    "sends each scheduled fire's prompt into that exact Session and creates none",
    () =>
      Effect.gen(function* () {
        const { database, node, scheduler } = yield* setup;
        yield* TestClock.adjust("16 minutes");
        yield* scheduler.idle;
        expect(node.requests).toEqual([
          { method: "session.show", parameters: { sessionId: targetId } },
          {
            method: "turn.send",
            parameters: {
              commandId: expect.stringMatching(/^fire_[0-9a-f]{32}\.send$/u),
              expectedRevision: "1",
              input: { text: "Check in.", type: "text" },
              sessionId: targetId,
            },
          },
        ]);
        expect(fires(database)).toEqual([
          { outcome: "started", reason: "", sessionId: targetId },
        ]);
      }),
  );

  it.effect(
    "fails the fire with a reason and sends nothing once the Session is archived",
    () =>
      Effect.gen(function* () {
        const { database, node, scheduler } = yield* setup;
        database
          .prepare("UPDATE sessions SET archived_at = ? WHERE session_id = ?")
          .run(START, targetId);
        yield* TestClock.adjust("16 minutes");
        yield* scheduler.idle;
        expect(node.requests).toEqual([]);
        expect(fires(database)).toEqual([
          {
            outcome: "failed",
            reason: "home_session_unavailable",
            sessionId: "",
          },
        ]);
      }),
  );
});
