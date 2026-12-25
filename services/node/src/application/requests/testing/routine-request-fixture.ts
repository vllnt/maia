import { Effect } from "effect";

import type { RoutinePrincipal } from "../../../routine/runner/index.js";
import { sessionPrincipalFixture } from "../../testing/session-principal.js";
import type { RoutineScheduledRequest } from "../routine-request.js";

export const routineId = `routine_${"r".repeat(32)}`;
export const agentId = `agent_${"a".repeat(32)}`;
export const otherProjectAgentId = `agent_${"b".repeat(32)}`;
export const automationActor = `actor_node-automation_routine-scheduler_${routineId}`;

export const create = (
  workspaceId: string,
  commandId: string,
  extra: {
    readonly agentId?: string;
    readonly connectionId?: string;
    readonly title?: string;
  } = {},
): RoutineScheduledRequest => ({
  method: "session.create",
  parameters: { commandId, expectedRevision: "0", workspaceId, ...extra },
});

export const stop = (
  sessionId: string,
  commandId: string,
  expectedRevision = "1",
): RoutineScheduledRequest => ({
  method: "session.stop",
  parameters: { commandId, expectedRevision, sessionId },
});

export const resume = (
  sessionId: string,
  commandId: string,
  expectedRevision: string,
): RoutineScheduledRequest => ({
  method: "session.resume",
  parameters: { commandId, expectedRevision, sessionId },
});

/** A routine over the fixture's Project that has created one Session. */
export const routineFixture = Effect.gen(function* () {
  const fixture = yield* sessionPrincipalFixture;
  const scope: RoutinePrincipal = { projectId: fixture.projectId, routineId };
  const created = yield* fixture.asRoutine(
    scope,
    create(fixture.workspaceId, "fire_a.create"),
  );
  if (created.method !== "session.create")
    return yield* Effect.die("Expected a created Session.");
  return {
    ...fixture,
    /** The actors of the receipts a command recorded. */
    actors: (commandId: string): readonly unknown[] =>
      fixture.raw
        .prepare("SELECT actor_id FROM command_receipts WHERE command_id = ?")
        .all(commandId)
        .flatMap((row) => Object.values(row)),
    created: created.session,
    own: { ...scope, sessionId: created.session.id },
    scope,
  };
});

/** A running Session the routine created on a Codex Connection, as a launch leaves it. */
export const startedSession = (node: Effect.Success<typeof routineFixture>) =>
  Effect.gen(function* () {
    const connectionId = yield* node.connection(1);
    const created = yield* node.asRoutine(
      node.scope,
      create(node.workspaceId, "fire_a.create.codex", { connectionId }),
    );
    if (created.method !== "session.create")
      return yield* Effect.die("Expected a created Session.");
    const sessionId = created.session.id;
    const own = { ...node.scope, sessionId };
    const started = yield* node.asRoutine(own, {
      method: "session.start",
      parameters: {
        commandId: "fire_a.start",
        expectedRevision: created.session.revision,
        sessionId,
      },
    });
    if (started.method !== "session.start")
      return yield* Effect.die("Expected a started Session.");
    const running = yield* node.asRoutine(own, {
      method: "session.show",
      parameters: { sessionId },
    });
    if (running.method !== "session.show")
      return yield* Effect.die("Expected the Session.");
    return { own, revision: running.session.revision, sessionId };
  });

/** The Session claims one new board task of the Workspace through its own credential, as a worker does; returns the task ID. */
export const holdTask = (
  node: Effect.Success<typeof routineFixture>,
  sessionId: string,
) =>
  Effect.gen(function* () {
    const created = yield* node.operator({
      method: "board.task.create",
      parameters: {
        commandId: "fire_a.board.create",
        path: "dev",
        text: "Fix the login.",
        workspaceId: node.workspaceId,
      },
    });
    if (created.method !== "board.task.create")
      return yield* Effect.die("Expected a created board task.");
    const { credential } = yield* node.launch(sessionId);
    const claimed = yield* node.asSession(credential, {
      method: "board.task.claim",
      parameters: {
        commandId: "fire_a.board.claim",
        expectedRevision: created.task.revision,
        taskId: created.task.id,
      },
    });
    if (!claimed.ok) return yield* Effect.die("Expected a claimed board task.");
    return created.task.id;
  });
