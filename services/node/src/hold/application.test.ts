import { performance } from "node:perf_hooks";

import type { HoldTarget } from "@maiaos/protocol";
import { Effect, Fiber, type Scope } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  type ExecutorRuntimes,
  type ExecutorSessionActivationInput,
  makeConversationRuntimeService,
  type SessionConversation,
} from "../harness/conversation/index.js";
import { RepositoryInspector } from "../project-workspace/repository/inspector.js";
import type { ResolvedProfilePaths } from "../runtime/profile-paths.js";
import { reconcileSessionActivations } from "../session/application/activation.js";
import {
  endStoppedSessionRuntime,
  executeSessionRequest,
} from "../session/application/requests.js";
import { executeTurnRequest } from "../session/turn/application/requests.js";
import type { NodeDatabaseResource } from "../storage/node-database.js";

import type { HoldRequestServices } from "./application.js";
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

const ADMISSION_BUDGET_MS = 100;
const FENCE_BUDGET_MS = 2000;
const TRIALS = 30;

const healthyInspector = RepositoryInspector.of({
  inspect: () => Effect.die("Holds never inspect a repository."),
  revalidate: () => Effect.void,
});

const conversation = (sessionId: string): SessionConversation => ({
  binding: {
    runtimeSessionId: unique(`runtime_session_${sessionId}`),
    runtimeThreadId: unique(`runtime_thread_${sessionId}`),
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
  const executors: ExecutorRuntimes = (kind) =>
    kind === "codex-cli" ? runtime : undefined;
  return { closedAt, executors };
});

const pollUntil = <TValue>(
  read: Effect.Effect<TValue, unknown>,
  done: (value: TValue) => boolean,
): Effect.Effect<TValue, unknown> =>
  read.pipe(
    Effect.flatMap((value) =>
      done(value)
        ? Effect.succeed(value)
        : Effect.sleep("2 millis").pipe(
            Effect.andThen(Effect.suspend(() => pollUntil(read, done))),
          ),
    ),
  );

type Base = {
  readonly database: NodeDatabaseResource;
  readonly holds: HoldRequestServices;
  readonly paths: ResolvedProfilePaths;
};
type Harness = Base & {
  readonly closedAt: ReadonlyMap<string, number>;
  readonly executors: ExecutorRuntimes;
};

const holdServices = (
  database: NodeDatabaseResource,
  executors?: ExecutorRuntimes,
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
        const events = yield* current.database.listEvents({
          afterCursor: "0",
          limit: 100,
        });
        const placedCursor = BigInt(confirmed.receipt.eventCursor);
        const lateCreates = events.filter(
          (event) =>
            event.eventType === "session.created" &&
            BigInt(event.cursor) > placedCursor,
        );
        return { admitted: raced.admitted, lateCreates: lateCreates.length };
      }),
    );
    expect(outcome.admitted).toBeGreaterThan(0);
    expect(outcome.lateCreates).toBe(0);
  });

  it("fences running Sessions on a held account within 2 s with typed outcomes", async () => {
    const samples = await withHarness((current) =>
      Effect.gen(function* () {
        const { workspaceId } = yield* Effect.promise(() =>
          registerWorkspace(current.database, "fence"),
        );
        const connectionId = yield* Effect.promise(() =>
          createConnection(current.database, "codex-held"),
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
        const { workspaceId } = yield* Effect.promise(() =>
          registerWorkspace(current.database, "accounts"),
        );
        const first = yield* Effect.promise(() =>
          createConnection(current.database, "codex-first"),
        );
        const second = yield* Effect.promise(() =>
          createConnection(current.database, "codex-second"),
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
