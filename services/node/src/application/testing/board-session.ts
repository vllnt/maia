import { Effect } from "effect";

import { sessionPrincipalFixture } from "./session-principal.js";

export type Fixture = Effect.Success<typeof sessionPrincipalFixture>;

/** The operator the board records as the principal a Session acts for. */
export const BOARD_OPERATOR = { id: "actor_local_user", kind: "person" };

/** A worker Session the operator created, from the Agent `agentId` names, running, with the credential its launch got. */
export const launchedWorker = (
  fixture: Fixture,
  commandId: string,
  from: { readonly agentId?: string } = {},
) =>
  Effect.gen(function* () {
    const created = yield* fixture.operator({
      method: "session.create",
      parameters: {
        commandId,
        expectedRevision: "0",
        role: "worker",
        workspaceId: fixture.workspaceId,
        ...from,
      },
    });
    const sessionId =
      created.method === "session.create" ? created.session.id : "";
    fixture.run(sessionId);
    return { ...(yield* fixture.launch(sessionId)), sessionId };
  });

export const errorOf = (
  effect: Effect.Effect<unknown, { readonly code: string }>,
) =>
  effect.pipe(
    Effect.flip,
    Effect.map((error) => error.code),
  );

export const createBoardTask = (fixture: Fixture, commandId: string) =>
  Effect.flatMap(
    fixture.operator({
      method: "board.task.create",
      parameters: {
        commandId,
        path: "dev",
        text: "Fix the login.",
        workspaceId: fixture.workspaceId,
      },
    }),
    (result) =>
      result.method === "board.task.create"
        ? Effect.succeed(result.task)
        : Effect.die("Expected a created task."),
  );

export const claimantSessionOf = (fixture: Fixture, taskId: string): unknown =>
  fixture.raw
    .prepare(
      "SELECT IFNULL(claimant_session_id, '') AS sessionId FROM board_tasks WHERE thread_id = ?",
    )
    .get(taskId);

/** The author column of a thread's root message. */
export const rootAuthorOf = (fixture: Fixture, threadId: string): unknown =>
  fixture.raw
    .prepare(
      `SELECT m.author AS author
       FROM board_threads th JOIN board_messages m ON m.message_id = th.thread_id
       WHERE th.thread_id = ?`,
    )
    .get(threadId);

/** A fresh fixture with a running worker Session and a ready task the operator created. */
export const workerWithTask = Effect.gen(function* () {
  const fixture = yield* sessionPrincipalFixture;
  const worker = yield* launchedWorker(fixture, "command_worker");
  const task = yield* createBoardTask(fixture, "command_create");
  return { fixture, task, worker };
});

/** The worker claims `task` at its revision through its own credential. */
export const claimAsWorker = (
  { fixture, task, worker }: Effect.Success<typeof workerWithTask>,
  commandId: string,
) =>
  fixture.asSession(worker.credential, {
    method: "board.task.claim",
    parameters: {
      commandId,
      expectedRevision: task.revision,
      taskId: task.id,
    },
  });
