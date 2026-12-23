import { it } from "@effect/vitest";
import { SESSION_ROLE_DENIED_ERROR_CODE } from "@maiaos/protocol";
import { Effect } from "effect";
import { describe, expect } from "vitest";

import type { RoutinePrincipal } from "../../routine/runner/index.js";
import { seedTestAgent } from "../../testing/agent.js";
import { stoppedChild } from "../testing/orchestrator.js";
import {
  registerOtherWorkspace,
  sessionPrincipalFixture,
} from "../testing/session-principal.js";

import type { RoutineScheduledRequest } from "./routine-request.js";

const routineId = `routine_${"r".repeat(32)}`;
const agentId = `agent_${"a".repeat(32)}`;
const otherProjectAgentId = `agent_${"b".repeat(32)}`;
const automationActor = `actor_node-automation_routine-scheduler_${routineId}`;

const create = (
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

const stop = (
  sessionId: string,
  commandId: string,
  expectedRevision = "1",
): RoutineScheduledRequest => ({
  method: "session.stop",
  parameters: { commandId, expectedRevision, sessionId },
});

const resume = (
  sessionId: string,
  commandId: string,
  expectedRevision: string,
): RoutineScheduledRequest => ({
  method: "session.resume",
  parameters: { commandId, expectedRevision, sessionId },
});

/** A routine over the fixture's Project that has created one Session. */
const routineFixture = Effect.gen(function* () {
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
const startedSession = (node: Effect.Success<typeof routineFixture>) =>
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
const holdTask = (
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

describe("routine scheduler requests", () => {
  it.effect("record the routine as the actor, not the operator", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const node = yield* routineFixture;
        yield* node.operator(create(node.workspaceId, "operator.create"));
        expect(node.actors("fire_a.create")).toEqual([automationActor]);
        expect(node.actors("operator.create")).toEqual(["actor_local_user"]);
      }),
    ),
  );

  it.effect("stop its own Session as the routine", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const node = yield* routineFixture;
        node.run(node.created.id);
        const shown = yield* node.asRoutine(node.own, {
          method: "session.show",
          parameters: { sessionId: node.created.id },
        });
        if (shown.method !== "session.show")
          return yield* Effect.die("Expected the Session.");
        const stopped = yield* node.asRoutine(
          node.own,
          stop(node.created.id, "fire_a.stop.1", shown.session.revision),
        );
        expect(stopped).toMatchObject({
          method: "session.stop",
          session: { state: "stopped" },
        });
        expect(node.actors("fire_a.stop.1")).toEqual([automationActor]);
      }),
    ),
  );

  it.effect("show its own Session with the board tasks it holds", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const node = yield* routineFixture;
        node.run(node.created.id);
        const taskId = yield* holdTask(node, node.created.id);
        const shown = yield* node.asRoutine(node.own, {
          method: "session.show",
          parameters: { sessionId: node.created.id },
        });
        if (shown.method !== "session.show")
          return yield* Effect.die("Expected the Session.");
        expect([
          shown.session.heldTaskCount,
          shown.session.heldTasks?.map(({ id }) => id),
        ]).toEqual([1, [taskId]]);
      }),
    ),
  );

  it.effect("resume its own stopped Session as the routine", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const node = yield* routineFixture;
        const { own, revision, sessionId } = yield* startedSession(node);
        const stopped = yield* node.asRoutine(
          own,
          stop(sessionId, "fire_a.stop.1", revision),
        );
        if (stopped.method !== "session.stop")
          return yield* Effect.die("Expected a stopped Session.");
        const resumed = yield* node.asRoutine(
          own,
          resume(sessionId, "fire_a.resume", stopped.session.revision),
        );
        expect(resumed).toMatchObject({
          method: "session.resume",
          session: { id: sessionId },
        });
        expect(node.actors("fire_a.resume")).toEqual([automationActor]);
      }),
    ),
  );

  it.effect(
    "delivers a routine turn to a stopped local orchestrator child",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        const { child, stopped } = yield* stoppedChild(fixture);
        const principal = {
          projectId: fixture.projectId,
          routineId,
          sessionId: child.id,
        };
        const resumed = yield* fixture.asRoutine(principal, {
          method: "session.resume",
          parameters: {
            commandId: "fire_child.resume",
            expectedRevision: stopped.revision,
            sessionId: child.id,
          },
        });
        expect(resumed.method).toBe("session.resume");
        const { session } = yield* fixture.database.showSession(child.id);
        expect(session.state).toBe("running");
        expect(
          yield* fixture.asRoutine(principal, {
            method: "turn.send",
            parameters: {
              commandId: "fire_child.send",
              expectedRevision: session.revision,
              input: { text: "Check the build.", type: "text" },
              sessionId: child.id,
            },
          }),
        ).toMatchObject({
          method: "turn.send",
          receipt: {
            actorId: automationActor,
          },
        });
      }).pipe(Effect.scoped),
  );

  it.effect(
    "send the same turn into its own Session twice and queue one turn",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const node = yield* routineFixture;
          const { own, revision, sessionId } = yield* startedSession(node);
          const send = node.asRoutine(own, {
            method: "turn.send",
            parameters: {
              commandId: "fire_a.send",
              expectedRevision: revision,
              input: { text: "Check the queue.", type: "text" },
              sessionId,
            },
          });
          const first = yield* send;
          const second = yield* send;
          expect([first, second]).toMatchObject([
            { delivery: "new", method: "turn.send" },
            { delivery: "duplicate", method: "turn.send" },
          ]);
          expect(
            node.raw
              .prepare(
                "SELECT COUNT(*) AS count FROM session_turns WHERE session_id = ?",
              )
              .all(sessionId),
          ).toEqual([{ count: 1 }]);
          expect(node.actors("fire_a.send")).toEqual([automationActor]);
        }),
      ),
  );

  it.effect("replay a launch without a second Session", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const node = yield* routineFixture;
        const again = yield* node.asRoutine(
          node.scope,
          create(node.workspaceId, "fire_a.create"),
        );
        expect(again).toMatchObject({ session: { id: node.created.id } });
        expect(node.actors("fire_a.create")).toHaveLength(1);
      }),
    ),
  );

  it.effect("create the Session of an Agent of the fire's Project", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const node = yield* routineFixture;
        yield* node.connection(4);
        seedTestAgent(node.raw, { agentId, projectId: node.projectId });
        const launched = yield* node.asRoutine(
          node.scope,
          create(node.workspaceId, "fire_c.create", { agentId }),
        );
        if (launched.method !== "session.create")
          return yield* Effect.die("Expected a created Session.");
        const row = node.raw
          .prepare(
            "SELECT agent_id, agent_revision FROM session_agents WHERE session_id = ?",
          )
          .get(launched.session.id);
        expect(Object.values(row ?? {})).toEqual([agentId, 1]);
      }),
    ),
  );

  it.effect("refuse an Agent of another Project", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const node = yield* routineFixture;
        const { workspace } = yield* node.database.showWorkspace(
          yield* registerOtherWorkspace(node.database),
        );
        seedTestAgent(node.raw, {
          agentId: otherProjectAgentId,
          projectId: workspace.projectId,
        });
        const failure = yield* Effect.flip(
          node.asRoutine(
            node.scope,
            create(node.workspaceId, "fire_c.other-agent", {
              agentId: otherProjectAgentId,
            }),
          ),
        );
        expect(failure.code).toBe("configuration_invalid");
        expect(node.actors("fire_c.other-agent")).toEqual([]);
      }),
    ),
  );

  it.effect("refuse what lies outside the fire's Project and Session", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const node = yield* routineFixture;
        const denied = [
          node.asRoutine(
            { ...node.scope, projectId: "project_other" },
            create(node.workspaceId, "fire_b.other-project"),
          ),
          node.asRoutine(node.scope, {
            method: "workspace.list",
            parameters: { limit: 10, projectId: "project_other" },
          }),
          node.asRoutine(
            node.scope,
            create(node.workspaceId, "fire_b.title", { title: "Free text" }),
          ),
          node.asRoutine(
            node.scope,
            stop(node.created.id, "fire_b.no-session"),
          ),
          node.asRoutine(
            node.own,
            stop("session_other", "fire_b.other-session"),
          ),
          node.asRoutine(
            node.scope,
            resume(node.created.id, "fire_b.resume-no-session", "1"),
          ),
          node.asRoutine(
            node.own,
            resume("session_other", "fire_b.resume-other-session", "1"),
          ),
        ];
        const failures = yield* Effect.forEach(denied, Effect.flip);
        expect(failures.map(({ code }) => code)).toEqual(
          denied.map(() => SESSION_ROLE_DENIED_ERROR_CODE),
        );
        expect(
          [
            "fire_b.other-project",
            "fire_b.title",
            "fire_b.no-session",
            "fire_b.other-session",
            "fire_b.resume-no-session",
            "fire_b.resume-other-session",
          ].flatMap(node.actors),
        ).toEqual([]);
      }),
    ),
  );
});
