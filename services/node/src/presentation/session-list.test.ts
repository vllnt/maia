import { it } from "@effect/vitest";
import {
  PRESENTATION_CATALOG_DIGEST,
  PRESENTATION_CATALOG_VERSION,
  type PresentationSessionListParameters,
} from "@maiaos/protocol";
import { Effect, Ref } from "effect";
import { expect } from "vitest";

import type {
  ExecutorRuntimeService,
  RuntimeSessionObservation,
} from "../harness/conversation/index.js";
import {
  steerUnsupported,
  testExecutorRegistry,
} from "../testing/fake-runtimes/index.js";

import { readSessionPresentation } from "./session-list.js";

const parameters: PresentationSessionListParameters = {
  catalogDigest: PRESENTATION_CATALOG_DIGEST,
  catalogVersion: PRESENTATION_CATALOG_VERSION,
  generation: 1,
  page: { afterCursor: "12", limit: 1, projectId: "project_one" },
  target: {
    containerId: "container_one",
    containerRevision: "2",
    membershipCursor: "cursor_used",
    projectId: "project_one",
    projectRevision: "3",
  },
  viewId: "view_sessions",
};
const container = {
  createdAt: "2026-09-20T00:00:00.000Z",
  id: "container_one",
  name: "Personal",
  revision: "2",
  schemaVersion: "maia.container/v1",
  updatedAt: "2026-09-20T00:00:00.000Z",
} as const;
const session = {
  createdAt: "2026-09-20T00:00:00.000Z",
  id: "session_one",
  projectId: "project_one",
  revision: "4",
  schemaVersion: 4,
  state: "idle",
  updatedAt: "2026-09-20T00:00:00.000Z",
  workspaceId: "workspace_execution",
  workspaceRevision: "1",
} as const;
const context = { actorId: "actor_local_user", nodeInstanceId: "instance_one" };
const fixture = (changeAfter: number, foreign = false) =>
  Effect.gen(function* () {
    const calls = yield* Ref.make<unknown[]>([]);
    const reads = yield* Ref.make(0);
    const database: Parameters<typeof readSessionPresentation>[0]["database"] =
      {
        executeContainerRequest: (actorId, request) =>
          Effect.gen(function* () {
            yield* Ref.update(calls, (prior) => [
              ...prior,
              { actorId, request },
            ]);
            const index = yield* Ref.updateAndGet(reads, (value) => value + 1);
            return {
              container: {
                ...container,
                revision: index >= changeAfter ? "9" : "2",
              },
              method: "container.show" as const,
              projects: [{ id: "project_one", name: "Notes", revision: "3" }],
            };
          }),
        listSessions: (input) =>
          Effect.gen(function* () {
            yield* Ref.update(calls, (prior) => [
              ...prior,
              { sessionPage: input },
            ]);
            return {
              items: [
                {
                  ...session,
                  projectId: foreign ? "project_other" : session.projectId,
                },
              ],
              method: "session.list" as const,
              nextCursor: "17",
            };
          }),
      };
    return { calls, database };
  });
it.effect(
  "Session presentation verifies exact membership before and after the separately paged Session read",
  () =>
    Effect.gen(function* () {
      const { calls, database } = yield* fixture(3);
      const result = yield* readSessionPresentation(
        { database, runtimes: {} },
        parameters,
        context,
      );
      expect(result.resources.items).toEqual([session]);
      expect(result.observations.items).toEqual([{ sessionId: session.id }]);
      expect(result.target).toEqual(parameters.target);
      expect(result.resources.nextCursor).toBe("17");
      expect(yield* Ref.get(calls)).toEqual([
        {
          actorId: context.actorId,
          request: {
            method: "container.show",
            parameters: {
              afterCursor: "cursor_used",
              containerId: "container_one",
              limit: 100,
            },
          },
        },
        { sessionPage: parameters.page },
        {
          actorId: context.actorId,
          request: {
            method: "container.show",
            parameters: {
              afterCursor: "cursor_used",
              containerId: "container_one",
              limit: 100,
            },
          },
        },
      ]);
    }),
);
it.effect(
  "changed membership denies before listing and after a racing Session response",
  () =>
    Effect.gen(function* () {
      yield* Effect.forEach([1, 2], (changeAfter) =>
        Effect.gen(function* () {
          const { calls, database } = yield* fixture(changeAfter);
          const error = yield* readSessionPresentation(
            { database, runtimes: {} },
            parameters,
            context,
          ).pipe(Effect.flip);
          expect(error.code).toBe("storage_conflict");
          expect((yield* Ref.get(calls)).length).toBe(
            changeAfter === 1 ? 1 : 3,
          );
        }),
      );
    }),
);
it.effect(
  "membership recheck supports the entire legal Project page, not just the renderer's first twenty",
  () =>
    Effect.gen(function* () {
      yield* Effect.forEach([20, 100], (selectedIndex) =>
        Effect.gen(function* () {
          const { database } = yield* fixture(3);
          const projects = Array.from({ length: 101 }, (_, index) => ({
            id:
              index === selectedIndex
                ? "project_one"
                : `project_${String(index)}`,
            name: "Notes",
            revision: "3",
          }));
          const bounded = {
            ...database,
            executeContainerRequest: (
              _actorId: string,
              request: Parameters<typeof database.executeContainerRequest>[1],
            ) => {
              if (request.method !== "container.show")
                return database.executeContainerRequest(_actorId, request);
              return Effect.succeed({
                container,
                method: "container.show" as const,
                projects: projects.slice(0, request.parameters.limit),
              });
            },
          };
          const result = yield* readSessionPresentation(
            { database: bounded, runtimes: {} },
            parameters,
            context,
          ).pipe(Effect.result);
          expect(result._tag).toBe(
            selectedIndex === 20 ? "Success" : "Failure",
          );
          if (result._tag === "Failure")
            expect(result.failure.code).toBe("storage_conflict");
        }),
      );
    }),
);
it.effect(
  "cross-Project Session rows fail closed after membership verification",
  () =>
    Effect.gen(function* () {
      const { database } = yield* fixture(3, true);
      const error = yield* readSessionPresentation(
        { database, runtimes: {} },
        parameters,
        context,
      ).pipe(Effect.flip);
      expect(error.code).toBe("internal_error");
    }),
);

const live = (sessionId: string): RuntimeSessionObservation => ({
  runtimeThreadId: `thread_${sessionId}`,
  sessionId,
  startedAt: 0,
  turn: { runtimeTurnId: "claude.turn.1", startedAt: 0, turnId: "turn_one" },
});
const claudeRuntime = (
  items: readonly RuntimeSessionObservation[],
): ExecutorRuntimeService => ({
  activateSession: () => Effect.void,
  interruptRunningTurn: () => Effect.succeed({ acknowledged: true }),
  observeSessions: Effect.succeed(items),
  steerRunningTurn: steerUnsupported,
  stopSession: () => Effect.succeed(true),
  wakeSession: () => Effect.void,
});
it.effect(
  "aligns each listed Session with its live runtime and leaves other Sessions out",
  () =>
    Effect.gen(function* () {
      const { database } = yield* fixture(3);
      const runtime = claudeRuntime([live("session_other"), live(session.id)]);
      const result = yield* readSessionPresentation(
        {
          database,
          runtimes: {
            executors: testExecutorRegistry({ ["claude-code"]: runtime }),
          },
        },
        parameters,
        context,
      );
      expect(result.observations.items).toEqual([
        {
          runtime: expect.objectContaining({
            health: "working",
            runtime: "claude-code",
            runtimeThreadId: `thread_${session.id}`,
            turn: expect.objectContaining({ turnId: "turn_one" }),
          }),
          sessionId: session.id,
        },
      ]);
    }),
);
