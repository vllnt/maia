import { it } from "@effect/vitest";
import { SESSION_ROLE_DENIED_ERROR_CODE } from "@maiaos/protocol";
import { Effect } from "effect";
import { describe, expect } from "vitest";

import type { RoutinePrincipal } from "../routine/index.js";

import type { RoutineScheduledRequest } from "./routine-request.js";
import { sessionPrincipalFixture } from "./testing/session-principal.js";

const routineId = `routine_${"r".repeat(32)}`;
const automationActor = `actor_node-automation_routine-scheduler_${routineId}`;

const create = (
  workspaceId: string,
  commandId: string,
  extra: { readonly title?: string } = {},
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
          ].flatMap(node.actors),
        ).toEqual([]);
      }),
    ),
  );
});
