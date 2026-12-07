import { it } from "@effect/vitest";
import {
  PROVIDER_SCHEMA_VERSION,
  providerPoolListResultSchema,
  SESSION_RESUME_REFUSED_ERROR_CODES,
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
import { driver, launched, sessionOf } from "../testing/orchestrator.js";
import {
  sessionPrincipalFixture,
  sessionPrincipalFixtureWithHeadroom,
} from "../testing/session-principal.js";

import { sendResume } from "./resume.js";

type Fixture = Effect.Success<typeof sessionPrincipalFixture>;

const errorOf = (effect: Effect.Effect<unknown, { readonly code: string }>) =>
  effect.pipe(
    Effect.flip,
    Effect.map((error) => error.code),
  );

/** An executor Session the operator created; `start` runs it, as the fake runtime reports it started at once. */
const createSession = (
  node: Fixture,
  {
    capacity = 4,
    start,
  }: { readonly capacity?: number; readonly start: boolean },
) =>
  Effect.gen(function* () {
    const connectionId = yield* node.connection(capacity);
    const created = yield* node.operator({
      method: "session.create",
      parameters: {
        commandId: "command_create",
        connectionId,
        expectedRevision: "0",
        workspaceId: node.workspaceId,
      },
    });
    if (created.method !== "session.create")
      return yield* Effect.die("Expected a created Session.");
    const sessionId = created.session.id;
    if (start)
      yield* node.operator({
        method: "session.start",
        parameters: {
          commandId: "command_start",
          expectedRevision: created.session.revision,
          sessionId,
        },
      });
    return sessionId;
  });

const revisionOf = (node: Fixture, sessionId: string) =>
  Effect.map(node.database.showSession(sessionId), ({ session }) => session);

/** A started Session the operator then stopped. */
const stoppedSession = (node: Fixture) =>
  Effect.gen(function* () {
    const sessionId = yield* createSession(node, { start: true });
    const running = yield* revisionOf(node, sessionId);
    yield* node.operator({
      method: "session.stop",
      parameters: {
        commandId: "command_stop",
        expectedRevision: running.revision,
        sessionId,
      },
    });
    return sessionId;
  });

const sendAt = (sessionId: string, expectedRevision: string) =>
  ({
    method: "turn.send",
    parameters: {
      commandId: "command_send",
      expectedRevision,
      input: { text: "Run the tests.", type: "text" },
      sessionId,
    },
  }) as const;

/** The turns a Session holds: the one running and the ones queued. */
const turnsOf = (node: Fixture, sessionId: string) =>
  Effect.map(
    node.database.readTurnQueue(sessionId),
    ({ activeTurn, queue }) => [
      ...(activeTurn === undefined ? [] : [activeTurn.id]),
      ...queue.map(({ id }) => id),
    ],
  );

const launchesOf = (node: Fixture, sessionId: string) =>
  node.executors.launched.filter((launch) => launch.sessionId === sessionId)
    .length;

const childFixture = Effect.gen(function* () {
  const node = yield* sessionPrincipalFixture;
  const connectionId = yield* node.connection(8);
  const parent = yield* launched(node, "command_parent", "orchestrator");
  const drive = driver(node, parent);
  const child = yield* drive.create("command_child", { connectionId });
  yield* drive.start(child, "command_child_start");
  const running = yield* revisionOf(node, child.id);
  yield* node.operator({
    method: "session.stop",
    parameters: {
      commandId: "command_child_stop",
      expectedRevision: running.revision,
      sessionId: child.id,
    },
  });
  return { ...node, child, parent };
});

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

  (["stopped", "failed"] as const).forEach((state) => {
    it.effect(
      `resumes a ${state} local orchestrator child through public send`,
      () =>
        Effect.gen(function* () {
          const node = yield* childFixture;
          if (state === "failed")
            node.raw
              .prepare(
                "UPDATE sessions SET state = 'failed' WHERE session_id = ?",
              )
              .run(node.child.id);
          const request = sendAt(
            node.child.id,
            (yield* revisionOf(node, node.child.id)).revision,
          );
          const sent = yield* node.asSession(node.parent.credential, request);
          expect(sent).toMatchObject({
            ok: true,
            result: { delivery: "new", turn: { sessionId: node.child.id } },
          });
          expect(
            sessionOf(
              yield* node.asSession(node.parent.credential, {
                method: "session.show",
                parameters: { sessionId: node.child.id },
              }),
            ).state,
          ).toBe("running");
          expect(
            yield* node.asSession(node.parent.credential, request),
          ).toMatchObject({ ok: true, result: { delivery: "duplicate" } });
          expect(launchesOf(node, node.child.id)).toBe(2);
        }).pipe(Effect.scoped),
    );
  });

  it.effect(
    "requires an explicit child resume to carry its parent's census",
    () =>
      Effect.gen(function* () {
        const node = yield* childFixture;
        const request = {
          method: "session.resume",
          parameters: {
            commandId: "command_explicit_child_resume",
            expectedRevision: (yield* revisionOf(node, node.child.id)).revision,
            sessionId: node.child.id,
          },
        } as const;
        expect(yield* errorOf(node.operator(request))).toBe("storage_conflict");
        expect((yield* revisionOf(node, node.child.id)).state).toBe("stopped");
        expect(launchesOf(node, node.child.id)).toBe(1);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "refuses a child send when other children fill its parent's cap",
    () =>
      Effect.gen(function* () {
        const node = yield* childFixture;
        const drive = driver(node, node.parent);
        yield* Effect.forEach([1, 2, 3, 4], (index) =>
          drive.create(`command_sibling_${String(index)}`),
        );
        const request = sendAt(
          node.child.id,
          (yield* revisionOf(node, node.child.id)).revision,
        );
        expect(yield* errorOf(node.operator(request))).toBe(
          "spawn_concurrency_exceeded",
        );
        expect((yield* revisionOf(node, node.child.id)).state).toBe("stopped");
        expect(yield* turnsOf(node, node.child.id)).toEqual([]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "requires a distributed claim when a local parent is a worker",
    () =>
      Effect.gen(function* () {
        const node = yield* sessionPrincipalFixture;
        const sessionId = yield* stoppedSession(node);
        const parent = yield* launched(node, "command_parent", "worker");
        node.raw
          .prepare(
            "INSERT INTO session_delegations(child_session_id, parent_session_id, bound_host_authority, created_at, depth) VALUES (?, ?, 0, ?, 2)",
          )
          .run(sessionId, parent.sessionId, "1970-01-01T00:00:00.000Z");
        const request = sendAt(
          sessionId,
          (yield* revisionOf(node, sessionId)).revision,
        );
        expect(yield* errorOf(node.operator(request))).toBe("storage_conflict");
        expect((yield* revisionOf(node, sessionId)).state).toBe("stopped");
        expect(yield* turnsOf(node, sessionId)).toEqual([]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "resumes a stopped Session at the revision the client saw, then delivers the turn once",
    () =>
      Effect.gen(function* () {
        const node = yield* sessionPrincipalFixture;
        const sessionId = yield* stoppedSession(node);
        const stopped = yield* revisionOf(node, sessionId);
        expect(stopped.state).toBe("stopped");
        expect(yield* errorOf(node.operator(sendAt(sessionId, "1")))).toBe(
          "storage_conflict",
        );
        expect(launchesOf(node, sessionId)).toBe(1);
        const send = sendAt(sessionId, stopped.revision);
        const sent = yield* node.operator(send);
        expect(sent).toMatchObject({
          delivery: "new",
          method: "turn.send",
          turn: { sessionId, state: "queued" },
        });
        expect((yield* revisionOf(node, sessionId)).state).toBe("running");
        expect(launchesOf(node, sessionId)).toBe(2);
        expect(node.executors.woken).toContain(sessionId);
        const retried = yield* node.operator(send);
        expect(retried).toMatchObject({ delivery: "duplicate" });
        if (sent.method !== "turn.send" || retried.method !== "turn.send")
          return yield* Effect.die("Expected turn sends.");
        expect(retried.turn.id).toBe(sent.turn.id);
        expect(yield* turnsOf(node, sessionId)).toEqual([sent.turn.id]);
        expect(launchesOf(node, sessionId)).toBe(2);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "delivers once when the same send arrives again while the first resumes it",
    () =>
      Effect.gen(function* () {
        const node = yield* sessionPrincipalFixture;
        const sessionId = yield* stoppedSession(node);
        const send = sendAt(
          sessionId,
          (yield* revisionOf(node, sessionId)).revision,
        );
        const both = yield* Effect.all(
          [node.operator(send), node.operator(send)],
          { concurrency: "unbounded" },
        );
        expect(
          both.map((result) => "delivery" in result && result.delivery).sort(),
        ).toEqual(["duplicate", "new"]);
        expect(yield* turnsOf(node, sessionId)).toHaveLength(1);
        expect(launchesOf(node, sessionId)).toBe(2);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "finishes a send whose resume landed before its turn, under the same command ID",
    () =>
      Effect.gen(function* () {
        const node = yield* sessionPrincipalFixture;
        const sessionId = yield* stoppedSession(node);
        const stopped = yield* revisionOf(node, sessionId);
        yield* node.operator({
          method: "session.resume",
          parameters: {
            commandId: "command_send.resume",
            expectedRevision: stopped.revision,
            sessionId,
          },
        });
        expect((yield* revisionOf(node, sessionId)).revision).not.toBe(
          stopped.revision,
        );
        const sent = yield* node.operator(sendAt(sessionId, stopped.revision));
        expect(sent).toMatchObject({ delivery: "new" });
        expect(yield* turnsOf(node, sessionId)).toHaveLength(1);
        expect(launchesOf(node, sessionId)).toBe(2);
      }).pipe(Effect.scoped),
  );

  it.effect("resumes a failed Session, then delivers the turn", () =>
    Effect.gen(function* () {
      const node = yield* sessionPrincipalFixture;
      const sessionId = yield* createSession(node, { start: true });
      node.raw
        .prepare("UPDATE sessions SET state = 'failed' WHERE session_id = ?")
        .run(sessionId);
      const failed = yield* revisionOf(node, sessionId);
      expect(failed.state).toBe("failed");
      const sent = yield* node.operator(sendAt(sessionId, failed.revision));
      expect(sent).toMatchObject({
        delivery: "new",
        turn: { state: "queued" },
      });
      expect((yield* revisionOf(node, sessionId)).state).toBe("running");
      expect(launchesOf(node, sessionId)).toBe(2);
    }).pipe(Effect.scoped),
  );

  it.effect("starts an idle Session, then delivers the turn", () =>
    Effect.gen(function* () {
      const node = yield* sessionPrincipalFixture;
      const sessionId = yield* createSession(node, { start: false });
      const idle = yield* revisionOf(node, sessionId);
      expect(idle.state).toBe("idle");
      const sent = yield* node.operator(sendAt(sessionId, idle.revision));
      expect(sent).toMatchObject({
        delivery: "new",
        turn: { state: "queued" },
      });
      expect((yield* revisionOf(node, sessionId)).state).toBe("running");
      expect(launchesOf(node, sessionId)).toBe(1);
    }).pipe(Effect.scoped),
  );

  it.effect(
    "refuses an archived Session with its typed code and resumes nothing",
    () =>
      Effect.gen(function* () {
        const node = yield* sessionPrincipalFixture;
        const sessionId = yield* stoppedSession(node);
        yield* node.operator({
          method: "session.archive",
          parameters: {
            commandId: "command_archive",
            expectedRevision: (yield* revisionOf(node, sessionId)).revision,
            sessionId,
          },
        });
        const archived = yield* revisionOf(node, sessionId);
        const refusal = yield* Effect.flip(
          node.operator(sendAt(sessionId, archived.revision)),
        );
        expect(refusal).toMatchObject({
          code: SESSION_RESUME_REFUSED_ERROR_CODES.archived,
          message: expect.stringContaining("unarchive"),
        });
        expect(yield* turnsOf(node, sessionId)).toEqual([]);
        expect(launchesOf(node, sessionId)).toBe(1);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "refuses a Session whose harness this Node does not run with its typed code",
    () =>
      Effect.gen(function* () {
        const node = yield* sessionPrincipalFixture;
        const created = yield* node.operator({
          method: "session.create",
          parameters: {
            commandId: "command_create_legacy",
            expectedRevision: "0",
            workspaceId: node.workspaceId,
          },
        });
        if (created.method !== "session.create")
          return yield* Effect.die("Expected a created Session.");
        const refusal = yield* Effect.flip(
          node.operator(sendAt(created.session.id, created.session.revision)),
        );
        expect(refusal).toMatchObject({
          code: SESSION_RESUME_REFUSED_ERROR_CODES.harness,
          message: expect.stringContaining("Enable its harness"),
        });
        expect((yield* revisionOf(node, created.session.id)).state).toBe(
          "idle",
        );
      }).pipe(Effect.scoped),
  );
});
