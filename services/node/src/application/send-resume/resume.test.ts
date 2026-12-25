import { it } from "@effect/vitest";
import {
  PROVIDER_SCHEMA_VERSION,
  providerPoolListResultSchema,
} from "@maiaos/protocol";
import { Effect } from "effect";
import { describe, expect } from "vitest";

import type {
  PiManagedRuntimeService,
  PiManagedSessionActivationInput,
} from "../../harness/pi-managed/index.js";
import {
  resumeSessionRequest,
  type SessionRequestServices,
} from "../../session/application/index.js";
import { sendTurnRequest } from "../../session/turn/application/index.js";
import {
  sessionPrincipalFixture,
  sessionPrincipalFixtureWithHeadroom,
} from "../testing/session-principal.js";

import { sendResume } from "./resume.js";
import {
  createSession,
  errorOf,
  launchesOf,
  revisionOf,
  sendAt,
  stoppedSession,
  turnsOf,
} from "./testing/send-resume-fixture.js";

describe("a send to a Session that does not run", () => {
  it.effect("starts a stopped Session that never ran and delivers once", () =>
    Effect.gen(function* () {
      const node = yield* sessionPrincipalFixture;
      const sessionId = yield* createSession(node, {
        capacity: 1,
        start: false,
      });
      yield* node.operator({
        method: "session.stop",
        parameters: {
          commandId: "command_stop_idle",
          expectedRevision: (yield* revisionOf(node, sessionId)).revision,
          sessionId,
        },
      });
      const request = sendAt(
        sessionId,
        (yield* revisionOf(node, sessionId)).revision,
      );
      expect(yield* node.operator(request)).toMatchObject({ delivery: "new" });
      expect(yield* node.operator(request)).toMatchObject({
        delivery: "duplicate",
      });
      expect((yield* revisionOf(node, sessionId)).state).toBe("running");
      expect(yield* turnsOf(node, sessionId)).toHaveLength(1);
      expect(launchesOf(node, sessionId)).toBe(1);
    }).pipe(Effect.scoped),
  );

  it.effect("refuses a missing activation after the Session already ran", () =>
    Effect.gen(function* () {
      const node = yield* sessionPrincipalFixture;
      const sessionId = yield* stoppedSession(node);
      node.raw
        .prepare("DELETE FROM session_runtime_activations WHERE session_id = ?")
        .run(sessionId);
      const stopped = yield* revisionOf(node, sessionId);
      expect(
        yield* errorOf(node.operator(sendAt(sessionId, stopped.revision))),
      ).toBe("storage_conflict");
      expect(yield* revisionOf(node, sessionId)).toEqual(stopped);
      expect(yield* turnsOf(node, sessionId)).toEqual([]);
      expect(launchesOf(node, sessionId)).toBe(1);
    }).pipe(Effect.scoped),
  );

  it.effect("refuses an initial restart when its history is incomplete", () =>
    Effect.gen(function* () {
      const node = yield* sessionPrincipalFixture;
      const sessionId = yield* createSession(node, { start: false });
      yield* node.operator({
        method: "session.stop",
        parameters: {
          commandId: "command_stop_idle",
          expectedRevision: (yield* revisionOf(node, sessionId)).revision,
          sessionId,
        },
      });
      node.raw
        .prepare(
          "DELETE FROM domain_events WHERE aggregate_id = ? AND aggregate_sequence = 1",
        )
        .run(sessionId);
      const stopped = yield* revisionOf(node, sessionId);
      expect(
        yield* errorOf(node.operator(sendAt(sessionId, stopped.revision))),
      ).toBe("storage_conflict");
      expect(yield* revisionOf(node, sessionId)).toEqual(stopped);
      expect(launchesOf(node, sessionId)).toBe(0);
    }).pipe(Effect.scoped),
  );

  it.effect(
    "selects and persists the first provider before a stopped initial launch",
    () =>
      Effect.gen(function* () {
        const launches: PiManagedSessionActivationInput[] = [];
        const pi: PiManagedRuntimeService = {
          activateSession: (input) =>
            Effect.gen(function* () {
              launches.push(input);
              yield* input.onStarted({
                executableVersion: "1.0.0-test",
                runtimeSessionId: "runtime_initial",
                runtimeThreadId: "thread_initial",
              });
            }),
          interruptRunningTurn: () => Effect.die("No turn is interrupted."),
          wakeSession: () => Effect.void,
        };
        const node = yield* sessionPrincipalFixtureWithHeadroom(Effect.void, {
          pi,
        });
        const created = yield* node.operator({
          method: "session.create",
          parameters: {
            commandId: "command_create_initial",
            expectedRevision: "0",
            workspaceId: node.workspaceId,
          },
        });
        if (created.method !== "session.create")
          return yield* Effect.die("Expected a created Session.");
        const sessionId = created.session.id;
        yield* node.operator({
          method: "session.stop",
          parameters: {
            commandId: "command_stop_initial",
            expectedRevision: created.session.revision,
            sessionId,
          },
        });
        let selections = 0;
        const services: SessionRequestServices = {
          database: node.database,
          inspector: {
            inspect: () => Effect.die("No repository is inspected."),
            revalidate: () => Effect.void,
          },
          pi,
          providerPools: {
            list: Effect.sync(() => {
              selections += 1;
              return providerPoolListResultSchema.parse({
                method: "provider.pool.list",
                pools: [
                  {
                    availableCredentialCount: 1,
                    credentialCount: 1,
                    default: true,
                    model: "example/model",
                    poolId: "pool_example",
                    providerId: "provider_example",
                  },
                ],
                releaseQualified: false,
                schemaVersion: PROVIDER_SCHEMA_VERSION,
              });
            }),
          },
          runtime: { maiaVersion: "0.0.0-test", runtimeDirectory: node.root },
        };
        const request = sendAt(
          sessionId,
          (yield* revisionOf(node, sessionId)).revision,
        );
        const send = sendTurnRequest(
          {
            database: node.database,
            pi,
            resumeForSend: sendResume(node.database, (wake, actorId) =>
              wake.method === "session.resume"
                ? resumeSessionRequest(services, wake, actorId).pipe(
                    Effect.asVoid,
                  )
                : Effect.die("A stopped Session resumes."),
            ),
          },
          request,
        );
        expect(yield* send).toMatchObject({ delivery: "new" });
        expect(yield* send).toMatchObject({ delivery: "duplicate" });
        expect(selections).toBe(1);
        expect(launches).toHaveLength(1);
        expect(launches[0]).toMatchObject({
          provider: {
            model: "example/model",
            poolId: "pool_example",
            providerId: "provider_example",
          },
          request: { kind: "start" },
        });
        expect(
          node.raw
            .prepare(
              "SELECT provider_pool_id AS poolId, provider_id AS providerId, model FROM session_runtime_activations WHERE session_id = ?",
            )
            .get(sessionId),
        ).toEqual({
          model: "example/model",
          poolId: "pool_example",
          providerId: "provider_example",
        });
        expect(yield* turnsOf(node, sessionId)).toHaveLength(1);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "fences a later stop after the send already read its wake proof",
    () =>
      Effect.gen(function* () {
        let afterWake: Effect.Effect<void, unknown> = Effect.void;
        const node = yield* sessionPrincipalFixtureWithHeadroom(Effect.void, {
          memoryHeadroom: Effect.suspend(() => afterWake).pipe(Effect.orDie),
        });
        const sessionId = yield* stoppedSession(node);
        const request = sendAt(
          sessionId,
          (yield* revisionOf(node, sessionId)).revision,
        );
        afterWake = Effect.gen(function* () {
          afterWake = Effect.void;
          yield* node.operator({
            method: "session.stop",
            parameters: {
              commandId: "command_racing_stop",
              expectedRevision: (yield* revisionOf(node, sessionId)).revision,
              sessionId,
            },
          });
          yield* node.operator({
            method: "session.resume",
            parameters: {
              commandId: "command_racing_resume",
              expectedRevision: (yield* revisionOf(node, sessionId)).revision,
              sessionId,
            },
          });
        });
        expect(yield* errorOf(node.operator(request))).toBe("storage_conflict");
        expect(yield* turnsOf(node, sessionId)).toEqual([]);
      }).pipe(Effect.scoped),
  );

  it.effect("fences an unfinished send after a later stop and resume", () =>
    Effect.gen(function* () {
      const node = yield* sessionPrincipalFixture;
      const sessionId = yield* stoppedSession(node);
      const request = sendAt(
        sessionId,
        (yield* revisionOf(node, sessionId)).revision,
      );
      yield* node.operator({
        method: "session.resume",
        parameters: { ...request.parameters, commandId: "command_send.resume" },
      });
      yield* node.operator({
        method: "session.stop",
        parameters: {
          commandId: "command_later_stop",
          expectedRevision: (yield* revisionOf(node, sessionId)).revision,
          sessionId,
        },
      });
      yield* node.operator({
        method: "session.resume",
        parameters: {
          commandId: "command_later_resume",
          expectedRevision: (yield* revisionOf(node, sessionId)).revision,
          sessionId,
        },
      });
      expect(yield* errorOf(node.operator(request))).toBe("storage_conflict");
      expect(yield* turnsOf(node, sessionId)).toEqual([]);
    }).pipe(Effect.scoped),
  );
});
