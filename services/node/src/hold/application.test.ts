import { performance } from "node:perf_hooks";

import type {
  HoldPlacePreviewResult,
  HoldTarget,
  NodeApiObservationRecord,
} from "@maiaos/protocol";
import { Effect, Fiber, type Scope } from "effect";
import { TestClock } from "effect/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  type ExecutorRegistry,
  type ExecutorSessionActivationInput,
  makeConversationRuntimeService,
  type SessionConversation,
} from "../harness/conversation/index.js";
import type { PiManagedSessionActivationInput } from "../harness/pi-managed/index.js";
import { RepositoryInspector } from "../project-workspace/repository/index.js";
import {
  makeNodeRuntimeError,
  makeProcessExitError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";
import type { ResolvedProfilePaths } from "../runtime/index.js";
import {
  endStoppedSessionRuntime,
  executeSessionRequest,
  reconcileSessionActivations,
  scheduleNewSessionActivation,
} from "../session/application/index.js";
import { executeTurnRequest } from "../session/turn/application/index.js";
import type { NodeDatabaseResource } from "../storage/database/index.js";
import { testExecutorRegistry } from "../testing/executor-registry.js";

import { executeHoldRequest, type HoldRequestServices } from "./application.js";
import {
  acquireDatabase,
  createConnection,
  createReadyPiSession,
  createSession,
  makePaths,
  percentile95,
  placeHold,
  registerWorkspace,
  releaseHold,
  removePaths,
  sendTurn,
  startPiSession,
  unique,
} from "./testing/fixture.js";

// The admission loops run real SQLite: under 1 s idle, 4.7 s under gate load.
vi.setConfig({ testTimeout: 20_000 });

const ADMISSION_BUDGET_MS = 100;
const FENCE_BUDGET_MS = 2000;
const TRIALS = 30;

const healthyInspector = RepositoryInspector.of({
  inspect: () => Effect.die("Holds never inspect a repository."),
  revalidate: () => Effect.void,
});

/** One stable thread per Session, so a resume recovers the same thread. */
const conversation = (sessionId: string): SessionConversation => ({
  binding: {
    runtimeSessionId: `runtime_session_${sessionId}`,
    runtimeThreadId: `runtime_thread_${sessionId}`,
  },
  failure: Effect.never,
  prompt: (input) =>
    Effect.succeed({ requestId: input.requestId, settled: Effect.never }),
});

/** A fake executor whose turns never settle; closing its scope ends the "process". */
const makeFakeExecutors = Effect.gen(function* () {
  const closedAt = new Map<string, number>();
  const runtime =
    yield* makeConversationRuntimeService<ExecutorSessionActivationInput>(
      {
        executableVersion: "0.0.0-test",
        openConversation: ({ activation }) =>
          Effect.acquireRelease(
            Effect.sync(() => conversation(activation.sessionId)),
            () =>
              Effect.sync(() => {
                closedAt.set(activation.sessionId, performance.now());
              }),
          ),
        runtimeName: "hold_test_executor",
      },
      { requestIdFor: (turnId) => `hold.${turnId}` },
    );
  const executors = testExecutorRegistry({ ["codex-cli"]: runtime });
  return { closedAt, executors };
});

const pollOnce = <TValue>(
  read: Effect.Effect<TValue, unknown>,
  done: (value: TValue) => boolean,
): Effect.Effect<TValue, unknown> =>
  read.pipe(
    Effect.flatMap((value) =>
      done(value)
        ? Effect.succeed(value)
        : Effect.sleep("2 millis").pipe(
            Effect.andThen(Effect.suspend(() => pollOnce(read, done))),
          ),
    ),
  );

/** Polls until `done`, failing the test after 10 seconds instead of hanging. */
const pollUntil = <TValue>(
  read: Effect.Effect<TValue, unknown>,
  done: (value: TValue) => boolean,
): Effect.Effect<TValue, unknown> =>
  pollOnce(read, done).pipe(Effect.timeout("10 seconds"));

/** Every journal event, page by page. */
const allEvents = (
  database: NodeDatabaseResource,
  afterCursor = "0",
): Effect.Effect<readonly NodeApiObservationRecord[], NodeRuntimeError> =>
  database.listObservationRecords({ afterCursor, limit: 64 }).pipe(
    Effect.flatMap((page) => {
      const last = page.at(-1);
      return last === undefined
        ? Effect.succeed(page)
        : allEvents(database, last.eventCursor).pipe(
            Effect.map((rest) => [...page, ...rest]),
          );
    }),
  );

const confirmRequest = (preview: HoldPlacePreviewResult) =>
  ({
    method: "hold.place.confirm",
    parameters: {
      commandId: preview.commandId,
      inputDigest: preview.inputDigest,
      proof: preview.proof,
      reason: preview.reason,
      running: preview.running,
      targets: preview.targets,
    },
  }) as const;

type Base = {
  readonly database: NodeDatabaseResource;
  readonly holds: HoldRequestServices;
  readonly paths: ResolvedProfilePaths;
};
type Harness = Base & {
  readonly closedAt: ReadonlyMap<string, number>;
  readonly executors: ExecutorRegistry;
};

const holdServices = (
  database: NodeDatabaseResource,
  executors?: ExecutorRegistry,
): HoldRequestServices => ({
  database,
  endSessionRuntime: (sessionId) =>
    endStoppedSessionRuntime(
      { database, ...(executors === undefined ? {} : { executors }) },
      sessionId,
    ),
});

/** Starts an account-bound Session on the fake executor with one live turn. */
const startBusySession = (
  harness: Harness,
  input: { readonly connectionId: string; readonly workspaceId: string },
) =>
  Effect.gen(function* () {
    const { database, executors } = harness;
    const created = yield* createSession(database, input);
    const sessionId = created.session.id;
    yield* executeSessionRequest(
      {
        database,
        executors,
        inspector: healthyInspector,
        runtime: { maiaVersion: "0.0.0-test", runtimeDirectory: "/tmp" },
      },
      {
        method: "session.start",
        parameters: {
          commandId: unique("command_start"),
          expectedRevision: "1",
          sessionId,
        },
      },
    );
    const running = yield* pollUntil(
      database.showSession(sessionId),
      (value) => value.session.state === "running",
    );
    const sent = yield* executeTurnRequest(
      { database, executors },
      {
        method: "turn.send",
        parameters: {
          commandId: unique("command_turn"),
          expectedRevision: running.session.revision,
          input: { text: "Work until stopped.", type: "text" },
          sessionId,
        },
      },
    );
    if (sent.method !== "turn.send") return yield* Effect.die("turn.send");
    yield* pollUntil(
      database.showTurn(sent.turn.id),
      (value) => value.turn.state === "running",
    );
    return { sessionId, turnId: sent.turn.id };
  });

/** Every new admission on the target, measured from the hold's receipt. */
const admissionRejections = (
  harness: Harness,
  input: {
    readonly idleSessionId: string;
    readonly readySessionId: string;
    readonly workspaceId: string;
  },
) =>
  Effect.gen(function* () {
    const { database } = harness;
    const ready = yield* database.showSession(input.readySessionId);
    return yield* Effect.all([
      Effect.flip(createSession(database, input)),
      Effect.flip(startPiSession(database, input.idleSessionId)),
      Effect.flip(
        sendTurn(database, {
          expectedRevision: ready.session.revision,
          sessionId: input.readySessionId,
        }),
      ),
    ]);
  });

let harness: Base | undefined;

const withHarness = <TValue>(
  use: (value: Harness) => Effect.Effect<TValue, unknown, Scope.Scope>,
): Promise<TValue> =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        if (harness === undefined) return yield* Effect.die("setup");
        const { closedAt, executors } = yield* makeFakeExecutors;
        return yield* use({
          ...harness,
          closedAt,
          executors,
          holds: holdServices(harness.database, executors),
        });
      }),
    ),
  );

beforeEach(async () => {
  const paths = await makePaths();
  const database = await acquireDatabase(paths);
  harness = { database, holds: holdServices(database), paths };
});

afterEach(async () => {
  if (harness !== undefined) {
    await Effect.runPromise(harness.database.release);
    await removePaths(harness.paths);
  }
  harness = undefined;
});

describe("emergency hold acceptance", () => {
  it("rejects matching admissions within 100 ms of the receipt and release restores them", async () => {
    const samples = await withHarness((current) =>
      Effect.gen(function* () {
        const { projectId, workspaceId } = yield* Effect.promise(() =>
          registerWorkspace(current.database, "admission"),
        );
        const readySessionId = yield* Effect.promise(() =>
          createReadyPiSession(current.database, workspaceId),
        );
        const target: HoldTarget = { id: projectId, kind: "project" };
        return yield* Effect.forEach(
          Array.from({ length: TRIALS }, (_, index) => index),
          () =>
            Effect.gen(function* () {
              const idle = yield* createSession(current.database, {
                workspaceId,
              });
              const { confirmed } = yield* placeHold(current.holds, {
                running: "keep",
                targets: [target],
              });
              const receivedAt = performance.now();
              const errors = yield* admissionRejections(current, {
                idleSessionId: idle.session.id,
                readySessionId,
                workspaceId,
              });
              const latency = performance.now() - receivedAt;
              expect(errors.map((error) => error.code)).toEqual([
                "held",
                "held",
                "held",
              ]);
              errors.forEach((error) => {
                expect(error.message).toContain(confirmed.hold.id);
              });
              yield* releaseHold(current.holds, confirmed.hold.id);
              const restored = yield* createSession(current.database, {
                workspaceId,
              });
              expect(restored.delivery).toBe("new");
              return latency;
            }),
        );
      }),
    );
    const p95Ms = percentile95(samples);
    process.stdout.write(
      `${JSON.stringify({ budgetMs: ADMISSION_BUDGET_MS, maxMs: Math.max(...samples), measure: "hold_admission_rejection", p95Ms, trials: samples.length })}\n`,
    );
    expect(p95Ms).toBeLessThan(ADMISSION_BUDGET_MS);
  });

  it("commits no admission after the hold receipt under a concurrent admission loop", async () => {
    const outcome = await withHarness((current) =>
      Effect.gen(function* () {
        const { projectId, workspaceId } = yield* Effect.promise(() =>
          registerWorkspace(current.database, "race"),
        );
        const attempts = Effect.gen(function* () {
          const result = yield* Effect.result(
            createSession(current.database, { workspaceId }),
          );
          return result._tag === "Success" ? "admitted" : result.failure.code;
        });
        const loop = (
          admitted: number,
        ): Effect.Effect<{ readonly admitted: number }> =>
          attempts.pipe(
            Effect.flatMap((code) =>
              code === "held"
                ? Effect.succeed({ admitted })
                : loop(admitted + (code === "admitted" ? 1 : 0)),
            ),
          );
        const racer = yield* Effect.forkChild(loop(0));
        yield* Effect.sleep("20 millis");
        const { confirmed } = yield* placeHold(current.holds, {
          running: "keep",
          targets: [{ id: projectId, kind: "project" }],
        });
        const raced = yield* Fiber.join(racer);
        const placedCursor = BigInt(confirmed.receipt.eventCursor);
        const creates = (yield* allEvents(current.database)).filter(
          (event) => event.eventType === "session.created",
        );
        return {
          admitted: raced.admitted,
          created: creates.length,
          lateCreates: creates.filter(
            (event) => BigInt(event.eventCursor) > placedCursor,
          ).length,
        };
      }),
    );
    expect(outcome.admitted).toBeGreaterThan(0);
    expect(outcome.created).toBe(outcome.admitted);
    expect(outcome.lateCreates).toBe(0);
  });

  it("fences running Sessions on a held account within 2 s with typed outcomes", async () => {
    const samples = await withHarness((current) =>
      Effect.gen(function* () {
        const { projectId, workspaceId } = yield* Effect.promise(() =>
          registerWorkspace(current.database, "fence"),
        );
        const connectionId = yield* Effect.promise(() =>
          createConnection(current.database, "codex-held", projectId),
        );
        return yield* Effect.forEach(
          Array.from({ length: TRIALS }, (_, index) => index),
          () =>
            Effect.gen(function* () {
              const busy = yield* startBusySession(current, {
                connectionId,
                workspaceId,
              });
              const startedAt = performance.now();
              const { confirmed, preview } = yield* placeHold(current.holds, {
                running: "stop",
                targets: [{ id: connectionId, kind: "connection" }],
              });
              const fencedMs = performance.now() - startedAt;
              expect(preview.sessions.map((value) => value.sessionId)).toEqual([
                busy.sessionId,
              ]);
              expect(confirmed.stoppedSessionIds).toEqual([busy.sessionId]);
              expect(current.closedAt.get(busy.sessionId)).toBeLessThanOrEqual(
                performance.now(),
              );
              const session = yield* current.database.showSession(
                busy.sessionId,
              );
              const turn = yield* current.database.showTurn(busy.turnId);
              expect(session.session.state).toBe("stopped");
              expect(turn.turn).toMatchObject({
                failureReason: "runtime_exited",
                state: "outcome-unknown",
              });
              yield* releaseHold(current.holds, confirmed.hold.id);
              return fencedMs;
            }),
        );
      }),
    );
    const p95Ms = percentile95(samples);
    process.stdout.write(
      `${JSON.stringify({ budgetMs: FENCE_BUDGET_MS, maxMs: Math.max(...samples), measure: "hold_stop_fence_including_runtime_end", p95Ms, trials: samples.length })}\n`,
    );
    expect(p95Ms).toBeLessThan(FENCE_BUDGET_MS);
  });

  it("keeps new Sessions off a held account and names the hold when every account is held", async () => {
    const outcome = await withHarness((current) =>
      Effect.gen(function* () {
        const { projectId, workspaceId } = yield* Effect.promise(() =>
          registerWorkspace(current.database, "accounts"),
        );
        const first = yield* Effect.promise(() =>
          createConnection(current.database, "codex-first", projectId),
        );
        const second = yield* Effect.promise(() =>
          createConnection(current.database, "codex-second", projectId),
        );
        const { confirmed } = yield* placeHold(current.holds, {
          running: "keep",
          targets: [{ id: first, kind: "connection" }],
        });
        const picked = yield* createSession(current.database, {
          executor: "codex-cli",
          workspaceId,
        });
        const named = yield* Effect.flip(
          createSession(current.database, { connectionId: first, workspaceId }),
        );
        yield* placeHold(current.holds, {
          running: "keep",
          targets: [{ id: second, kind: "connection" }],
        });
        const none = yield* Effect.flip(
          createSession(current.database, {
            executor: "codex-cli",
            workspaceId,
          }),
        );
        return { confirmed, named, none, picked, second };
      }),
    );
    expect(outcome.picked.session.executor?.connectionId).toBe(outcome.second);
    expect(outcome.named).toMatchObject({ code: "held" });
    expect(outcome.named.message).toContain(outcome.confirmed.hold.id);
    expect(outcome.none).toMatchObject({ code: "held" });
  });

  it("never ends the runtime of a Session resumed after release when a confirmation replays", async () => {
    const outcome = await withHarness((current) =>
      Effect.gen(function* () {
        const { projectId, workspaceId } = yield* Effect.promise(() =>
          registerWorkspace(current.database, "replay"),
        );
        const connectionId = yield* Effect.promise(() =>
          createConnection(current.database, "codex-replay", projectId),
        );
        const busy = yield* startBusySession(current, {
          connectionId,
          workspaceId,
        });
        const { confirmed, preview } = yield* placeHold(current.holds, {
          running: "stop",
          targets: [{ id: connectionId, kind: "connection" }],
        });
        yield* releaseHold(current.holds, confirmed.hold.id);
        const stopped = yield* current.database.showSession(busy.sessionId);
        yield* executeSessionRequest(
          {
            database: current.database,
            executors: current.executors,
            inspector: healthyInspector,
            runtime: { maiaVersion: "0.0.0-test", runtimeDirectory: "/tmp" },
          },
          {
            method: "session.resume",
            parameters: {
              commandId: unique("command_resume"),
              expectedRevision: stopped.session.revision,
              sessionId: busy.sessionId,
            },
          },
        );
        yield* pollUntil(
          current.database.showSession(busy.sessionId),
          (value) => value.session.state === "running",
        );
        const closedBefore = current.closedAt.get(busy.sessionId);
        const replayed = yield* executeHoldRequest(
          current.holds,
          confirmRequest(preview),
        );
        const after = yield* current.database.showSession(busy.sessionId);
        return {
          closedAfter: current.closedAt.get(busy.sessionId),
          closedBefore,
          delivery:
            replayed.method === "hold.place.confirm" && replayed.delivery,
          state: after.session.state,
        };
      }),
    );
    expect(outcome.delivery).toBe("duplicate");
    expect(outcome.state).toBe("running");
    expect(outcome.closedAfter).toBe(outcome.closedBefore);
  });

  it("tries every stopped runtime and answers retryably when one does not end", async () => {
    if (harness === undefined) throw new Error("setup");
    const { database, holds } = harness;
    const { projectId, workspaceId } = await registerWorkspace(
      database,
      "ending",
    );
    const first = await createReadyPiSession(database, workspaceId);
    const second = await createReadyPiSession(database, workspaceId);
    const attempts: string[] = [];
    const failing: HoldRequestServices = {
      database,
      endSessionRuntime: (sessionId) =>
        Effect.sync(() => attempts.push(sessionId)).pipe(
          Effect.andThen(
            sessionId === first
              ? Effect.fail(makeNodeRuntimeError("storage_failed", "boom"))
              : Effect.succeed(true),
          ),
        ),
    };
    const preview = await Effect.runPromise(
      executeHoldRequest(failing, {
        method: "hold.place.preview",
        parameters: {
          commandId: unique("command_hold"),
          reason: "Drill",
          running: "stop",
          targets: [{ id: projectId, kind: "project" }],
        },
      }),
    );
    if (preview.method !== "hold.place.preview") throw new Error("preview");
    const error = await Effect.runPromise(
      Effect.flip(executeHoldRequest(failing, confirmRequest(preview))),
    );
    expect(error).toMatchObject({ code: "saturated", retryable: true });
    expect(error.message).toContain(preview.holdId);
    expect(attempts.toSorted()).toEqual([first, second].toSorted());
    const replayed = await Effect.runPromise(
      executeHoldRequest(holds, confirmRequest(preview)),
    );
    expect(replayed).toMatchObject({
      delivery: "duplicate",
      hold: { id: preview.holdId, state: "active" },
    });
  });

  it("fails a queued launch closed when its Project is held before the launch", async () => {
    if (harness === undefined) throw new Error("setup");
    const { database, holds, paths } = harness;
    const { projectId, workspaceId } = await registerWorkspace(
      database,
      "launch",
    );
    const created = await Effect.runPromise(
      createSession(database, { workspaceId }),
    );
    await Effect.runPromise(startPiSession(database, created.session.id));
    await Effect.runPromise(
      placeHold(holds, {
        running: "keep",
        targets: [{ id: projectId, kind: "project" }],
      }),
    );
    await Effect.runPromise(
      scheduleNewSessionActivation(
        {
          database,
          inspector: healthyInspector,
          pi: {
            activateSession: () => Effect.die("A held launch ran."),
            interruptRunningTurn: () => Effect.die("No turn is live."),
            wakeSession: () => Effect.void,
          },
          runtime: {
            maiaVersion: "0.0.0-test",
            runtimeDirectory: paths.runtimeDirectory,
          },
        },
        created.session.id,
      ),
    );
    const failed = await Effect.runPromise(
      database.showSession(created.session.id),
    );
    expect(failed.session.state).toBe("failed");
  });

  it("does not try a recovering Session again once its Project is held during the wait", async () => {
    if (harness === undefined) throw new Error("setup");
    const { database, holds, paths } = harness;
    const { projectId, workspaceId } = await registerWorkspace(
      database,
      "retry_hold",
    );
    const sessionId = await createReadyPiSession(database, workspaceId);
    const opens: string[] = [];
    const settle = Effect.forEach(Array.from({ length: 8 }), () =>
      Effect.yieldNow.pipe(Effect.andThen(TestClock.adjust("2 seconds"))),
    );
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const pi =
            yield* makeConversationRuntimeService<PiManagedSessionActivationInput>(
              {
                executableVersion: "0.0.0-test",
                openConversation: () =>
                  Effect.suspend(() => {
                    opens.push("open");
                    return Effect.fail(
                      makeProcessExitError("The process ended."),
                    );
                  }),
                runtimeName: "test_runtime",
              },
              { requestIdFor: (turnId) => `runtime.${turnId}` },
            );
          yield* reconcileSessionActivations({
            database,
            inspector: healthyInspector,
            pi,
            runtime: {
              maiaVersion: "0.0.0-test",
              runtimeDirectory: paths.runtimeDirectory,
            },
          });
          yield* Effect.yieldNow;
          // The first try ended and the Session waits; now a hold covers its Project.
          yield* placeHold(holds, {
            running: "keep",
            targets: [{ id: projectId, kind: "project" }],
          });
          yield* settle;
        }),
      ).pipe(Effect.provide(TestClock.layer())),
    );
    const shown = await Effect.runPromise(database.showSession(sessionId));
    expect(opens).toEqual(["open"]);
    expect(shown.session.state).toBe("failed");
  });

  it("keeps holds across a restart and recovery never resumes held work", async () => {
    if (harness === undefined) throw new Error("setup");
    const { database, holds, paths } = harness;
    const { projectId, workspaceId } = await registerWorkspace(
      database,
      "restart",
    );
    const sessionId = await createReadyPiSession(database, workspaceId);
    const { confirmed } = await Effect.runPromise(
      placeHold(holds, {
        running: "keep",
        targets: [{ id: projectId, kind: "project" }],
      }),
    );
    await Effect.runPromise(database.release);
    const reopened = await acquireDatabase(paths);
    harness = { ...harness, database: reopened, holds: holdServices(reopened) };
    const listed = await Effect.runPromise(
      reopened.executeHoldRequest("actor_local_user", {
        method: "hold.list",
        parameters: { limit: 10, state: "active" },
      }),
    );
    expect(listed).toMatchObject({
      items: [{ id: confirmed.hold.id, state: "active" }],
    });
    await Effect.runPromise(
      reconcileSessionActivations({
        database: reopened,
        inspector: healthyInspector,
        pi: {
          activateSession: () => Effect.die("Recovery resumed held work."),
          interruptRunningTurn: () => Effect.die("No turn is live."),
          wakeSession: () => Effect.void,
        },
        runtime: {
          maiaVersion: "0.0.0-test",
          runtimeDirectory: paths.runtimeDirectory,
        },
      }),
    );
    const recovered = await Effect.runPromise(reopened.showSession(sessionId));
    expect(recovered.session.state).toBe("failed");
    await expect(
      Effect.runPromise(createSession(reopened, { workspaceId })),
    ).rejects.toMatchObject({ code: "held" });
  });
});
