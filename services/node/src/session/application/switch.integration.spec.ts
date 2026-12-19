import { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import { EXECUTOR_IDS } from "@maiaos/protocol";
import { Deferred, Effect, Fiber, Result } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { RepositoryInspector } from "../../project-workspace/repository/index.js";
import {
  executeTurnRequest,
  sendTurnRequest,
} from "../turn/application/index.js";

import {
  reconcileSessionActivations,
  scheduleResumedSession,
} from "./activation.js";
import { executeSessionRequest } from "./requests.js";
import {
  actorId,
  type InPlaceOptions,
  type LaunchMode,
  makeInPlaceNode,
  type Target,
} from "./testing/in-place-fixture.js";

/** The in-place Node with a raw handle on its database, for the rows a test reads. */
const makeInPlaceFixture = (options?: InPlaceOptions) =>
  Effect.gen(function* () {
    const node = yield* makeInPlaceNode(options);
    const rawDb = yield* Effect.acquireRelease(
      Effect.sync(() => new DatabaseSync(node.databasePath)),
      (db) =>
        Effect.sync(() => {
          db.close();
        }),
    );
    return { ...node, rawDb };
  });

type Fixture = Effect.Success<ReturnType<typeof makeInPlaceFixture>>;
type Services = Fixture["services"];

const mint = Effect.fn("mint")(function* (
  fx: Fixture,
  commandId: string,
  target: Target,
) {
  const p = yield* executeSessionRequest(fx.services, {
    method: "session.switch.preview",
    parameters: {
      commandId,
      mode: "in-place",
      sessionId: fx.sessionId,
      target,
    },
  });
  if (p.method !== "session.switch.preview")
    return yield* Effect.die("Switch preview expected.");
  return {
    commandId: p.commandId,
    expectedRevision: p.expectedRevision,
    inputDigest: p.inputDigest,
    mode: "in-place" as const,
    proof: p.proof,
    sessionId: p.sessionId,
    target: p.target,
    validUntil: p.validUntil,
  };
});

type Confirmation = Effect.Success<ReturnType<typeof mint>>;

const submit = (services: Services, parameters: Confirmation) =>
  Effect.result(
    executeSessionRequest(services, {
      method: "session.switch.confirm",
      parameters,
    }),
  );

const codex = (fx: Fixture): Target => ({
  connectionId: fx.codexConn,
  executor: EXECUTOR_IDS.codex,
});

const expectedRevisionOf = (fx: Fixture) =>
  fx.database
    .showSession(fx.sessionId)
    .pipe(Effect.map(({ session }) => session.revision));

const lifecycle = (
  fx: Fixture,
  {
    commandId,
    method,
  }: {
    readonly commandId: string;
    readonly method: "session.resume" | "session.stop";
  },
  services: Services = fx.services,
) =>
  Effect.gen(function* () {
    const expectedRevision = yield* expectedRevisionOf(fx);
    return yield* Effect.result(
      executeSessionRequest(services, {
        method,
        parameters: { commandId, expectedRevision, sessionId: fx.sessionId },
      }),
    );
  });

const settingsEdit = (fx: Fixture, commandId: string) =>
  Effect.gen(function* () {
    const expectedRevision = yield* expectedRevisionOf(fx);
    return yield* Effect.result(
      executeSessionRequest(fx.services, {
        method: "session.settings.set",
        parameters: {
          commandId,
          expectedRevision,
          model: "model-edit",
          sessionId: fx.sessionId,
        },
      }),
    );
  });

/** The Session's state beside its activation's status. */
const pair = (fx: Fixture) =>
  fx.rawDb
    .prepare(
      `SELECT sessions.state AS state, activation.status AS status
       FROM sessions LEFT JOIN session_runtime_activations AS activation
         USING (session_id)
       WHERE sessions.session_id = ?`,
    )
    .get(fx.sessionId);

/** The count of these commands that left a receipt. */
const receipts = (fx: Fixture, commandIds: readonly string[]) =>
  commandIds.filter(
    (commandId) =>
      fx.rawDb
        .prepare("SELECT 1 FROM command_receipts WHERE command_id = ?")
        .get(commandId) !== undefined,
  ).length;

/** Stops recorded after the Session's last executor switch. */
const stopsAfterSwitch = (fx: Fixture) =>
  fx.rawDb
    .prepare(
      `SELECT count(*) AS stops FROM domain_events
       WHERE aggregate_id = ? AND event_type = 'session.stopped'
         AND global_sequence > (
           SELECT max(global_sequence) FROM domain_events
           WHERE aggregate_id = ? AND event_type = 'session.executor.switched'
         )`,
    )
    .get(fx.sessionId, fx.sessionId);

const conflictOf = (result: Result.Result<unknown, unknown>) =>
  Result.isFailure(result) ? result.failure : "succeeded";

const retryableConflict = { code: "storage_conflict", retryable: true };

/**
 * Services whose first launch cancellation holds once it returns, until the
 * test releases it, and which count every cancellation they run.
 */
const held = (fx: Fixture) =>
  Effect.gen(function* () {
    const entered = yield* Deferred.make<boolean>();
    const release = yield* Deferred.make<boolean>();
    const { database } = fx.services;
    let calls = 0;
    const cancel = <TError>(
      sessionId: string,
      unwanted: Effect.Effect<boolean, TError>,
    ) => {
      calls += 1;
      const ran = database.launches.cancel(sessionId, unwanted);
      return calls > 1
        ? ran
        : ran.pipe(
            Effect.tap(() =>
              Deferred.succeed(entered, true).pipe(
                Effect.andThen(Deferred.await(release)),
              ),
            ),
          );
    };
    const services = {
      ...fx.services,
      database: { ...database, launches: { ...database.launches, cancel } },
    };
    return { calls: () => calls, entered, release, services };
  });

/** Services that count the launch cancellations they run. */
const counted = (fx: Fixture) => {
  const { database } = fx.services;
  let calls = 0;
  const cancel = <TError>(
    sessionId: string,
    unwanted: Effect.Effect<boolean, TError>,
  ) => {
    calls += 1;
    return database.launches.cancel(sessionId, unwanted);
  };
  const services = {
    ...fx.services,
    database: { ...database, launches: { ...database.launches, cancel } },
  };
  return { calls: () => calls, services };
};

/** Services whose switch fence, once taken, waits until the test releases it. */
const pausedFence = (fx: Fixture) =>
  Effect.gen(function* () {
    const fenced = yield* Deferred.make<boolean>();
    const go = yield* Deferred.make<boolean>();
    const { database } = fx.services;
    const fence: typeof database.inPlaceSwitch.fence = (input) =>
      database.inPlaceSwitch
        .fence(input)
        .pipe(
          Effect.tap(() =>
            Deferred.succeed(fenced, true).pipe(
              Effect.andThen(Deferred.await(go)),
            ),
          ),
        );
    const inPlaceSwitch = { ...database.inPlaceSwitch, fence };
    const services = {
      ...fx.services,
      database: { ...database, inPlaceSwitch },
    };
    return { fenced, go, services };
  });

/** A recovery launch that waits in its repository check until released. */
const pausedRecovery = (fx: Fixture) =>
  Effect.gen(function* () {
    const entered = yield* Deferred.make<boolean>();
    const gate = yield* Deferred.make<boolean>();
    let cancelled = 0;
    const revalidate = () =>
      Deferred.succeed(entered, true).pipe(
        Effect.andThen(Deferred.await(gate)),
        Effect.onInterrupt(() =>
          Effect.sync(() => {
            cancelled += 1;
          }),
        ),
      );
    const services = {
      ...fx.services,
      inspector: RepositoryInspector.of({
        inspect: () => Effect.die("unexpected inspection"),
        revalidate,
      }),
    };
    return { cancelled: () => cancelled, entered, gate, services };
  });

describe("an in-place switch's fence", () => {
  it.effect.each([
    { launch: false, state: "running", status: "ready" },
    { launch: "stall", state: "starting", status: "launching" },
  ] as const)(
    "refuses a second switch and an edit while a relaunch holds it, and the relaunch ends $state/$status",
    ({ launch, state, status }) =>
      Effect.gen(function* () {
        let mode: LaunchMode = false;
        const fx = yield* makeInPlaceFixture({ failNextLaunch: () => mode });
        const first = yield* mint(fx, "cmd_a", codex(fx));
        const second = yield* mint(fx, "cmd_b", codex(fx));
        const hold = yield* held(fx);
        mode = launch;

        const [relaunched, refused] = yield* Effect.all(
          [
            submit(hold.services, first),
            Deferred.await(hold.entered).pipe(
              Effect.andThen(
                Effect.all([
                  submit(fx.services, second),
                  settingsEdit(fx, "cmd_edit"),
                ]),
              ),
              Effect.ensuring(Deferred.succeed(hold.release, true)),
            ),
          ],
          { concurrency: 2 },
        );

        expect(Result.isSuccess(relaunched)).toBe(true);
        expect(refused.map(conflictOf)).toMatchObject([
          retryableConflict,
          retryableConflict,
        ]);
        expect(hold.calls()).toBe(1);
        expect(pair(fx)).toEqual({ state, status });
        expect(receipts(fx, ["cmd_a", "cmd_b", "cmd_edit"])).toBe(1);
        expect(stopsAfterSwitch(fx)).toEqual({ stops: 0 });
      }),
  );

  it.effect(
    "releases the fence when the switch is interrupted the moment it takes it",
    () =>
      Effect.gen(function* () {
        const fx = yield* makeInPlaceFixture();
        const relaunch = yield* mint(fx, "cmd_a", codex(fx));
        const paused = yield* pausedFence(fx);
        const switching = yield* Effect.forkChild(
          submit(paused.services, relaunch),
        );
        yield* Deferred.await(paused.fenced);
        const interrupting = yield* Effect.forkChild(
          Fiber.interrupt(switching),
        );
        yield* Effect.yieldNow;
        yield* Deferred.succeed(paused.go, true);
        yield* Fiber.join(interrupting);

        expect(
          fx.rawDb
            .prepare(
              "SELECT switch_fence AS fence FROM sessions WHERE session_id = ?",
            )
            .get(fx.sessionId)?.fence,
        ).toBeNull();
        expect(pair(fx)).toEqual({ state: "stopped", status: "stopped" });
        expect(receipts(fx, ["cmd_a"])).toBe(0);
      }),
  );

  it.effect(
    "leaves one of two relaunches confirmed together running, and never stops it",
    () =>
      Effect.gen(function* () {
        const fx = yield* makeInPlaceFixture();
        const first = yield* mint(fx, "cmd_a", codex(fx));
        const second = yield* mint(fx, "cmd_b", codex(fx));

        const results = yield* Effect.all(
          [submit(fx.services, first), submit(fx.services, second)],
          { concurrency: 2 },
        );

        expect(results.filter(Result.isSuccess)).toHaveLength(1);
        expect(results.filter(Result.isFailure).map(conflictOf)).toMatchObject([
          retryableConflict,
        ]);
        expect(pair(fx)).toEqual({ state: "running", status: "ready" });
        expect(receipts(fx, ["cmd_a", "cmd_b"])).toBe(1);
        expect(stopsAfterSwitch(fx)).toEqual({ stops: 0 });
      }),
  );

  it.effect.each(["recovering", "stopped"] as const)(
    "refuses to resume a %s Session while a relaunch holds the fence, and the relaunch ends running",
    (start) =>
      Effect.gen(function* () {
        const fx = yield* makeInPlaceFixture();
        yield* start === "recovering"
          ? fx.database.claimReadySessionRecovery(fx.sessionId)
          : lifecycle(fx, { commandId: "cmd_stop", method: "session.stop" });
        const relaunch = yield* mint(fx, "cmd_a", codex(fx));
        const hold = yield* held(fx);
        const resumer = counted(fx);

        const [relaunched, resumed] = yield* Effect.all(
          [
            submit(hold.services, relaunch),
            Deferred.await(hold.entered).pipe(
              Effect.andThen(
                lifecycle(
                  fx,
                  { commandId: "cmd_resume", method: "session.resume" },
                  resumer.services,
                ),
              ),
              Effect.ensuring(Deferred.succeed(hold.release, true)),
            ),
          ],
          { concurrency: 2 },
        );

        expect(conflictOf(resumed)).toMatchObject(retryableConflict);
        expect(resumer.calls()).toBe(0);
        expect(Result.isSuccess(relaunched)).toBe(true);
        expect(pair(fx)).toEqual({ state: "running", status: "ready" });
        expect(receipts(fx, ["cmd_a", "cmd_resume"])).toBe(1);
      }),
  );

  it.effect(
    "lets a person's stop win over a held relaunch, whose late abort never stops the switch after it",
    () =>
      Effect.gen(function* () {
        const fx = yield* makeInPlaceFixture();
        const stale = yield* mint(fx, "cmd_a", codex(fx));
        const hold = yield* held(fx);

        const [abandoned] = yield* Effect.all(
          [
            submit(hold.services, stale),
            Deferred.await(hold.entered).pipe(
              Effect.andThen(
                lifecycle(fx, {
                  commandId: "cmd_stop",
                  method: "session.stop",
                }),
              ),
              Effect.andThen(
                Effect.gen(function* () {
                  expect(pair(fx)).toEqual({
                    state: "stopped",
                    status: "stopped",
                  });
                  const next = yield* mint(fx, "cmd_b", codex(fx));
                  expect(
                    Result.isSuccess(yield* submit(fx.services, next)),
                  ).toBe(true);
                }),
              ),
              Effect.ensuring(Deferred.succeed(hold.release, true)),
            ),
          ],
          { concurrency: 2 },
        );

        expect(conflictOf(abandoned)).toMatchObject({
          code: "storage_conflict",
        });
        expect(pair(fx)).toEqual({ state: "running", status: "ready" });
        expect(receipts(fx, ["cmd_a", "cmd_b", "cmd_stop"])).toBe(2);
        expect(stopsAfterSwitch(fx)).toEqual({ stops: 0 });
      }),
  );

  it.effect(
    "clears the fence of a relaunch interrupted in its drain, and stops the Session it fenced",
    () =>
      Effect.gen(function* () {
        const fx = yield* makeInPlaceFixture();
        const interrupted = yield* mint(fx, "cmd_a", codex(fx));
        const hold = yield* held(fx);

        const fiber = yield* Effect.forkChild(
          submit(hold.services, interrupted),
        );
        yield* Deferred.await(hold.entered);
        yield* Fiber.interrupt(fiber);

        expect(pair(fx)).toEqual({ state: "stopped", status: "stopped" });
        expect(receipts(fx, ["cmd_a"])).toBe(0);
        const next = yield* mint(fx, "cmd_b", codex(fx));
        expect(Result.isSuccess(yield* submit(fx.services, next))).toBe(true);
        expect(pair(fx)).toEqual({ state: "running", status: "ready" });
      }),
  );

  it.effect(
    "finishes a failed relaunch's cleanup when an interruption arrives during it",
    () =>
      Effect.gen(function* () {
        let stops = false;
        const fx = yield* makeInPlaceFixture({ stopResult: () => stops });
        const failing = yield* mint(fx, "cmd_a", codex(fx));
        const entered = yield* Deferred.make<boolean>();
        const gate = yield* Deferred.make<boolean>();
        const { database } = fx.services;
        const slowCleanup = {
          ...fx.services,
          database: {
            ...database,
            inPlaceSwitch: {
              ...database.inPlaceSwitch,
              markStopped: (
                target: Parameters<
                  typeof database.inPlaceSwitch.markStopped
                >[0],
              ) =>
                Deferred.succeed(entered, true).pipe(
                  Effect.andThen(Deferred.await(gate)),
                  Effect.andThen(database.inPlaceSwitch.markStopped(target)),
                ),
            },
          },
        };

        const fiber = yield* Effect.forkChild(submit(slowCleanup, failing));
        yield* Deferred.await(entered);
        yield* Effect.sync(() => {
          fiber.interruptUnsafe();
        });
        yield* Deferred.succeed(gate, true);
        yield* Fiber.await(fiber);

        expect(pair(fx)).toEqual({ state: "stopped", status: "stopped" });
        stops = true;
        const next = yield* mint(fx, "cmd_b", codex(fx));
        expect(Result.isSuccess(yield* submit(fx.services, next))).toBe(true);
        expect(pair(fx)).toEqual({ state: "running", status: "ready" });
      }),
  );

  it.effect(
    "settles a fence its owner never cleared when the Node reconciles at startup",
    () =>
      Effect.gen(function* () {
        let stops = false;
        const fx = yield* makeInPlaceFixture({ stopResult: () => stops });
        const crashed = yield* mint(fx, "cmd_a", codex(fx));
        const { database } = fx.services;
        const noCleanup = {
          ...fx.services,
          database: {
            ...database,
            inPlaceSwitch: {
              ...database.inPlaceSwitch,
              markStopped: () => Effect.void,
            },
          },
        };
        yield* submit(noCleanup, crashed);

        yield* reconcileSessionActivations(fx.services);

        expect(pair(fx)).toEqual({ state: "stopped", status: "stopped" });
        stops = true;
        const next = yield* mint(fx, "cmd_b", codex(fx));
        expect(Result.isSuccess(yield* submit(fx.services, next))).toBe(true);
        expect(pair(fx)).toEqual({ state: "running", status: "ready" });
      }),
  );

  it.effect(
    "replays a committed relaunch's receipt to a retry under its command ID",
    () =>
      Effect.gen(function* () {
        const fx = yield* makeInPlaceFixture();
        const relaunch = yield* mint(fx, "cmd_a", codex(fx));

        const first = yield* submit(fx.services, relaunch);
        const retried = yield* submit(fx.services, relaunch);

        if (
          !Result.isSuccess(first) ||
          !Result.isSuccess(retried) ||
          !("receipt" in first.success)
        )
          return yield* Effect.die("Both confirmations should succeed.");
        expect(retried.success).toMatchObject({
          delivery: "duplicate",
          receipt: { receiptId: first.success.receipt.receiptId },
        });
        expect(receipts(fx, ["cmd_a"])).toBe(1);
        expect(pair(fx)).toEqual({ state: "running", status: "ready" });
      }),
  );

  it.effect(
    "lets a relaunch that failed its drains fence again under its command ID, then accepts an edit",
    () =>
      Effect.gen(function* () {
        let stops = true;
        const fx = yield* makeInPlaceFixture({ stopResult: () => stops });
        yield* lifecycle(fx, { commandId: "cmd_stop", method: "session.stop" });
        const relaunch = yield* mint(fx, "cmd_a", codex(fx));
        stops = false;

        const failed = [
          yield* submit(fx.services, relaunch),
          yield* submit(fx.services, relaunch),
        ];
        stops = true;
        const retried = yield* submit(fx.services, relaunch);
        const edited = yield* settingsEdit(fx, "cmd_edit");

        expect(failed.map(conflictOf)).toMatchObject([
          { code: "saturated" },
          { code: "saturated" },
        ]);
        expect(Result.isSuccess(retried)).toBe(true);
        expect(Result.isSuccess(edited)).toBe(true);
        expect(receipts(fx, ["cmd_a", "cmd_edit"])).toBe(2);
        expect(pair(fx)).toEqual({ state: "running", status: "ready" });
      }),
  );
});

/** Resumes that cancel a paused recovery, then lose or win against an edit. */
const resumeOvertaken = (fx: Fixture, resumes: number, edit: boolean) =>
  Effect.gen(function* () {
    const recovery = yield* pausedRecovery(fx);
    yield* fx.database.claimReadySessionRecovery(fx.sessionId);
    const holds = yield* Effect.all(
      Array.from({ length: resumes }, () => held(fx)),
    );
    const resumed = holds.map((hold, index) =>
      lifecycle(
        fx,
        { commandId: `cmd_resume_${String(index)}`, method: "session.resume" },
        hold.services,
      ),
    );
    const overtaking = Effect.all(
      holds.map((hold) => Deferred.await(hold.entered)),
    ).pipe(
      Effect.andThen(edit ? settingsEdit(fx, "cmd_edit") : Effect.void),
      Effect.ensuring(
        Effect.all(holds.map((hold) => Deferred.succeed(hold.release, true))),
      ),
    );
    const [, results] = yield* Effect.all(
      [
        scheduleResumedSession(recovery.services, fx.sessionId),
        Deferred.await(recovery.entered).pipe(
          Effect.andThen(
            Effect.all(
              [Effect.all(resumed, { concurrency: "unbounded" }), overtaking],
              {
                concurrency: "unbounded",
              },
            ),
          ),
          Effect.ensuring(Deferred.succeed(recovery.gate, true)),
        ),
      ],
      { concurrency: 2 },
    );
    yield* TestClock.adjust("60 seconds");
    return { cancelled: recovery.cancelled(), resumed: results[0] };
  });

describe("a resume that loses its compare-and-set", () => {
  it.effect(
    "restores the recovery it cancelled when an edit overtakes it",
    () =>
      Effect.gen(function* () {
        const fx = yield* makeInPlaceFixture();

        const { cancelled, resumed } = yield* resumeOvertaken(fx, 1, true);

        expect(cancelled).toBe(1);
        expect(resumed.map(conflictOf)).toMatchObject([retryableConflict]);
        expect(receipts(fx, ["cmd_edit", "cmd_resume_0"])).toBe(1);
        expect(fx.activations).toHaveLength(2);
        expect(pair(fx)).toEqual({ state: "running", status: "ready" });
      }),
  );

  it.effect("resumes the Session when nothing overtakes it", () =>
    Effect.gen(function* () {
      const fx = yield* makeInPlaceFixture();

      const { cancelled, resumed } = yield* resumeOvertaken(fx, 1, false);

      expect(cancelled).toBe(1);
      expect(resumed.filter(Result.isSuccess)).toHaveLength(1);
      expect(fx.activations).toHaveLength(2);
      expect(pair(fx)).toEqual({ state: "running", status: "ready" });
    }),
  );

  it.effect(
    "restores the cancelled recovery once when two resumes lose to the same edit",
    () =>
      Effect.gen(function* () {
        const fx = yield* makeInPlaceFixture();

        const { cancelled, resumed } = yield* resumeOvertaken(fx, 2, true);

        expect(cancelled).toBe(1);
        expect(resumed.map(conflictOf)).toMatchObject([
          retryableConflict,
          retryableConflict,
        ]);
        expect(fx.activations).toHaveLength(2);
        expect(pair(fx)).toEqual({ state: "running", status: "ready" });
      }),
  );
});

/**
 * Runs `work` while a relaunch to Codex holds the Session's fence, its drain
 * paused after its first cancel; answers both outcomes.
 */
const whileFenced = <TValue, TError>(
  fx: Fixture,
  work: (relaunch: Confirmation) => Effect.Effect<TValue, TError>,
) =>
  Effect.gen(function* () {
    const relaunch = yield* mint(fx, "cmd_a", codex(fx));
    const hold = yield* held(fx);
    const [relaunched, worked] = yield* Effect.all(
      [
        submit(hold.services, relaunch),
        Deferred.await(hold.entered).pipe(
          Effect.andThen(Effect.result(work(relaunch))),
          Effect.ensuring(Deferred.succeed(hold.release, true)),
        ),
      ],
      { concurrency: 2 },
    );
    return { relaunch, relaunched, worked };
  });

const sessionWrite = (
  fx: Fixture,
  method: "session.archive" | "session.rename" | "session.start",
) =>
  Effect.gen(function* () {
    const expectedRevision = yield* expectedRevisionOf(fx);
    const parameters = {
      commandId: `cmd_${method}`,
      expectedRevision,
      sessionId: fx.sessionId,
    };
    return yield* method === "session.rename"
      ? executeSessionRequest(fx.services, {
          method,
          parameters: { ...parameters, title: "Renamed" },
        })
      : executeSessionRequest(fx.services, { method, parameters });
  });

const sendTurn = (fx: Fixture, commandId: string) =>
  Effect.gen(function* () {
    const expectedRevision = yield* expectedRevisionOf(fx);
    return yield* sendTurnRequest(
      fx.services,
      {
        method: "turn.send",
        parameters: {
          commandId,
          expectedRevision,
          input: { text: "Next.", type: "text" },
          sessionId: fx.sessionId,
        },
      },
      actorId,
    );
  });

const interruptTurn = (fx: Fixture, turnId: string) =>
  Effect.gen(function* () {
    const expectedRevision = yield* expectedRevisionOf(fx);
    return yield* executeTurnRequest(fx.services, {
      method: "turn.interrupt",
      parameters: { commandId: "cmd_interrupt", expectedRevision, turnId },
    });
  });

/** A late failure report from the runtime the Session ran before the switch. */
const lateFailure = (fx: Fixture) =>
  Effect.gen(function* () {
    const first = fx.activations[0];
    if (first === undefined) return yield* Effect.die("A launch expected.");
    yield* first.input.onFailed("activation_failed", {
      code: "provider_unavailable",
      message: "Simulated late failure.",
    });
  });

describe("work that arrives while a relaunch holds the fence", () => {
  it.effect.each(["recovering", "running"] as const)(
    "refuses a rename and a turn sent to a %s Session, retryably, and the relaunch ends running",
    (start) =>
      Effect.gen(function* () {
        const fx = yield* makeInPlaceFixture();
        if (start === "recovering")
          yield* fx.database.claimReadySessionRecovery(fx.sessionId);

        const { relaunched, worked } = yield* whileFenced(fx, () =>
          Effect.all([
            Effect.result(sessionWrite(fx, "session.rename")),
            Effect.result(sendTurn(fx, "cmd_send")),
          ]),
        );

        if (!Result.isSuccess(worked)) return yield* Effect.die("Work ran.");
        expect(worked.success.map(conflictOf)).toMatchObject([
          retryableConflict,
          retryableConflict,
        ]);
        expect(Result.isSuccess(relaunched)).toBe(true);
        expect(pair(fx)).toEqual({ state: "running", status: "ready" });
        expect(receipts(fx, ["cmd_a", "cmd_session.rename", "cmd_send"])).toBe(
          1,
        );
      }),
  );

  it.effect(
    "refuses a person's interrupt of a queued turn, retryably, and the turn waits for the relaunched runtime",
    () =>
      Effect.gen(function* () {
        const fx = yield* makeInPlaceFixture();
        const sent = yield* sendTurn(fx, "cmd_send");

        const { relaunched, worked } = yield* whileFenced(fx, () =>
          interruptTurn(fx, sent.turn.id),
        );

        expect(conflictOf(worked)).toMatchObject(retryableConflict);
        expect(Result.isSuccess(relaunched)).toBe(true);
        expect(pair(fx)).toEqual({ state: "running", status: "ready" });
        expect(receipts(fx, ["cmd_a", "cmd_interrupt"])).toBe(1);
        expect(
          fx.rawDb
            .prepare("SELECT state FROM session_turns WHERE turn_id = ?")
            .get(sent.turn.id),
        ).toEqual({ state: "queued" });
      }),
  );

  it.effect(
    "refuses a start of an idle Session, retryably, and the switch ends idle on Codex",
    () =>
      Effect.gen(function* () {
        const fx = yield* makeInPlaceFixture({ idle: true });

        const { relaunched, worked } = yield* whileFenced(fx, () =>
          sessionWrite(fx, "session.start"),
        );

        expect(conflictOf(worked)).toMatchObject(retryableConflict);
        expect(Result.isSuccess(relaunched)).toBe(true);
        expect(pair(fx)?.state).toBe("idle");
        expect(pair(fx)?.status).toBeNull();
        const { session } = yield* fx.database.showSession(fx.sessionId);
        expect(session.executor).toMatchObject({ connectionId: fx.codexConn });
        expect(receipts(fx, ["cmd_a", "cmd_session.start"])).toBe(1);
        expect(fx.activations).toHaveLength(0);
      }),
  );

  it.effect(
    "lets an archive win as a person's stop does, and the relaunch's late abort changes nothing",
    () =>
      Effect.gen(function* () {
        const fx = yield* makeInPlaceFixture();

        const { relaunched, worked } = yield* whileFenced(fx, () =>
          sessionWrite(fx, "session.archive"),
        );

        expect(Result.isSuccess(worked)).toBe(true);
        expect(conflictOf(relaunched)).toMatchObject({
          code: "storage_conflict",
        });
        expect(pair(fx)).toEqual({ state: "stopped", status: "stopped" });
        expect(receipts(fx, ["cmd_a", "cmd_session.archive"])).toBe(1);
        expect(fx.activations).toHaveLength(1);
      }),
  );

  it.effect(
    "refuses its own retry while the relaunch is in flight, then replays the one receipt",
    () =>
      Effect.gen(function* () {
        const fx = yield* makeInPlaceFixture();

        const { relaunch, relaunched, worked } = yield* whileFenced(
          fx,
          (same) => submit(fx.services, same),
        );
        const replayed = yield* submit(fx.services, relaunch);

        if (!Result.isSuccess(worked)) return yield* Effect.die("Work ran.");
        expect(conflictOf(worked.success)).toMatchObject(retryableConflict);
        expect(Result.isSuccess(relaunched)).toBe(true);
        expect(Result.isSuccess(replayed) && replayed.success).toMatchObject({
          delivery: "duplicate",
        });
        expect(receipts(fx, ["cmd_a"])).toBe(1);
        expect(fx.activations).toHaveLength(2);
        expect(pair(fx)).toEqual({ state: "running", status: "ready" });
      }),
  );

  it.effect(
    "ignores the replaced runtime's failure reports during and after the relaunch",
    () =>
      Effect.gen(function* () {
        const fx = yield* makeInPlaceFixture();

        const { relaunched } = yield* whileFenced(fx, () => lateFailure(fx));
        yield* lateFailure(fx);

        expect(Result.isSuccess(relaunched)).toBe(true);
        expect(fx.activations).toHaveLength(2);
        expect(pair(fx)).toEqual({ state: "running", status: "ready" });
        expect(stopsAfterSwitch(fx)).toEqual({ stops: 0 });
      }),
  );
});

describe("a resume's restore of the recovery it cancelled", () => {
  it.effect("restores it when the resume's drain then fails", () =>
    Effect.gen(function* () {
      let stops = true;
      const fx = yield* makeInPlaceFixture({ stopResult: () => stops });
      const recovery = yield* pausedRecovery(fx);
      yield* fx.database.claimReadySessionRecovery(fx.sessionId);
      const recovering = yield* Effect.forkChild(
        scheduleResumedSession(recovery.services, fx.sessionId),
      );
      yield* Deferred.await(recovery.entered);
      stops = false;

      const resumed = yield* lifecycle(fx, {
        commandId: "cmd_resume",
        method: "session.resume",
      });
      stops = true;
      yield* Deferred.succeed(recovery.gate, true);
      yield* Fiber.join(recovering);
      yield* TestClock.adjust("60 seconds");

      expect(conflictOf(resumed)).toMatchObject({ code: "saturated" });
      expect(recovery.cancelled()).toBe(1);
      expect(fx.activations).toHaveLength(2);
      expect(pair(fx)).toEqual({ state: "running", status: "ready" });
    }),
  );

  it.effect(
    "restores it once when the resume is interrupted after its drain ended it",
    () =>
      Effect.gen(function* () {
        const fx = yield* makeInPlaceFixture();
        const recovery = yield* pausedRecovery(fx);
        yield* fx.database.claimReadySessionRecovery(fx.sessionId);
        const hold = yield* held(fx);
        const recovering = yield* Effect.forkChild(
          scheduleResumedSession(recovery.services, fx.sessionId),
        );
        yield* Deferred.await(recovery.entered);

        const resuming = yield* Effect.forkChild(
          lifecycle(
            fx,
            { commandId: "cmd_resume", method: "session.resume" },
            hold.services,
          ),
        );
        yield* Deferred.await(hold.entered);
        const interrupting = yield* Effect.forkChild(Fiber.interrupt(resuming));
        yield* Effect.yieldNow;
        yield* Deferred.succeed(hold.release, true);
        yield* Fiber.join(interrupting);
        yield* Fiber.join(recovering);
        yield* TestClock.adjust("60 seconds");

        expect(recovery.cancelled()).toBe(1);
        expect(receipts(fx, ["cmd_resume"])).toBe(0);
        expect(fx.activations).toHaveLength(2);
        expect(pair(fx)).toEqual({ state: "running", status: "ready" });
      }),
  );

  it.effect(
    "never restores it over the launch of a second resume that won meanwhile",
    () =>
      Effect.gen(function* () {
        const fx = yield* makeInPlaceFixture();
        const recovery = yield* pausedRecovery(fx);
        const winner = yield* pausedRecovery(fx);
        yield* fx.database.claimReadySessionRecovery(fx.sessionId);
        const hold = yield* held(fx);
        const recovering = yield* Effect.forkChild(
          scheduleResumedSession(recovery.services, fx.sessionId),
        );
        yield* Deferred.await(recovery.entered);

        const losing = yield* Effect.forkChild(
          lifecycle(
            fx,
            { commandId: "cmd_resume_a", method: "session.resume" },
            hold.services,
          ),
        );
        yield* Deferred.await(hold.entered);
        const winning = yield* Effect.forkChild(
          lifecycle(
            fx,
            { commandId: "cmd_resume_b", method: "session.resume" },
            winner.services,
          ),
        );
        yield* Deferred.await(winner.entered);
        yield* Deferred.succeed(hold.release, true);
        const lost = yield* Fiber.join(losing);
        yield* Deferred.succeed(winner.gate, true);
        yield* Deferred.succeed(recovery.gate, true);
        const won = yield* Fiber.join(winning);
        yield* Fiber.join(recovering);
        yield* TestClock.adjust("60 seconds");

        expect(conflictOf(lost)).toMatchObject(retryableConflict);
        expect(Result.isSuccess(won)).toBe(true);
        expect(fx.activations).toHaveLength(2);
        expect(pair(fx)).toEqual({ state: "running", status: "ready" });
      }),
  );
});

describe("a resume that a relaunch's fence overtakes", () => {
  it.effect(
    "refuses the resume at its commit when the fence opened after its drain, and the relaunch ends running",
    () =>
      Effect.gen(function* () {
        const fx = yield* makeInPlaceFixture();
        yield* lifecycle(fx, { commandId: "cmd_stop", method: "session.stop" });
        const relaunch = yield* mint(fx, "cmd_a", codex(fx));
        const resumeHold = yield* held(fx);
        const switchHold = yield* held(fx);

        const resuming = yield* Effect.forkChild(
          lifecycle(
            fx,
            { commandId: "cmd_resume", method: "session.resume" },
            resumeHold.services,
          ),
        );
        yield* Deferred.await(resumeHold.entered);
        const relaunching = yield* Effect.forkChild(
          submit(switchHold.services, relaunch),
        );
        yield* Deferred.await(switchHold.entered);
        yield* Deferred.succeed(resumeHold.release, true);
        const resumed = yield* Fiber.join(resuming);
        yield* Deferred.succeed(switchHold.release, true);
        const relaunched = yield* Fiber.join(relaunching);

        expect(conflictOf(resumed)).toMatchObject(retryableConflict);
        expect(Result.isSuccess(relaunched)).toBe(true);
        expect(pair(fx)).toEqual({ state: "running", status: "ready" });
        expect(receipts(fx, ["cmd_a", "cmd_resume"])).toBe(1);
      }),
  );

  it.effect("restores nothing when the losing resume ended no launch", () =>
    Effect.gen(function* () {
      const fx = yield* makeInPlaceFixture();
      yield* fx.database.claimReadySessionRecovery(fx.sessionId);
      const hold = yield* held(fx);

      const resuming = yield* Effect.forkChild(
        lifecycle(
          fx,
          { commandId: "cmd_resume", method: "session.resume" },
          hold.services,
        ),
      );
      yield* Deferred.await(hold.entered);
      yield* settingsEdit(fx, "cmd_edit");
      yield* Deferred.succeed(hold.release, true);
      const resumed = yield* Fiber.join(resuming);
      yield* TestClock.adjust("60 seconds");

      expect(conflictOf(resumed)).toMatchObject(retryableConflict);
      expect(fx.activations).toHaveLength(1);
      expect(pair(fx)).toEqual({ state: "recovering", status: "recovering" });
    }),
  );
});
