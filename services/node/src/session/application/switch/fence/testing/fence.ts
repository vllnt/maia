import { EXECUTOR_IDS } from "@maiaos/protocol";
import { Deferred, Effect, Result } from "effect";
import { TestClock } from "effect/testing";

import { RepositoryInspector } from "../../../../../project-workspace/repository/index.js";
import {
  executeTurnRequest,
  sendTurnRequest,
} from "../../../../turn/application/index.js";
import {
  executeSessionRequest,
  scheduleResumedSession,
} from "../../../index.js";
import type { makeInPlaceFixture } from "../../testing/in-place.js";
import { actorId } from "../../testing/node-database.js";
import type { Target } from "../../testing/successor.js";

export type Fixture = Effect.Success<ReturnType<typeof makeInPlaceFixture>>;
export type Services = Fixture["services"];

export const mint = Effect.fn("mint")(function* (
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

export type Confirmation = Effect.Success<ReturnType<typeof mint>>;

export const submit = (services: Services, parameters: Confirmation) =>
  Effect.result(
    executeSessionRequest(services, {
      method: "session.switch.confirm",
      parameters,
    }),
  );

export const codex = (fx: Fixture): Target => ({
  connectionId: fx.codexConn,
  executor: EXECUTOR_IDS.codex,
});

export const expectedRevisionOf = (fx: Fixture) =>
  fx.database
    .showSession(fx.sessionId)
    .pipe(Effect.map(({ session }) => session.revision));

export const lifecycle = (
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

export const settingsEdit = (fx: Fixture, commandId: string) =>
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
export const pair = (fx: Fixture) =>
  fx.rawDb
    .prepare(
      `SELECT sessions.state AS state, activation.status AS status
       FROM sessions LEFT JOIN session_runtime_activations AS activation
         USING (session_id)
       WHERE sessions.session_id = ?`,
    )
    .get(fx.sessionId);

/** The count of these commands that left a receipt. */
export const receipts = (fx: Fixture, commandIds: readonly string[]) =>
  commandIds.filter(
    (commandId) =>
      fx.rawDb
        .prepare("SELECT 1 FROM command_receipts WHERE command_id = ?")
        .get(commandId) !== undefined,
  ).length;

/** Stops recorded after the Session's last executor switch. */
export const stopsAfterSwitch = (fx: Fixture) =>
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

export const conflictOf = (result: Result.Result<unknown, unknown>) =>
  Result.isFailure(result) ? result.failure : "succeeded";

export const retryableConflict = { code: "storage_conflict", retryable: true };

/**
 * Services whose first launch cancellation holds once it returns, until the
 * test releases it, and which count every cancellation they run.
 */
export const held = (fx: Fixture) =>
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
export const counted = (fx: Fixture) => {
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
export const pausedFence = (fx: Fixture) =>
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
export const pausedRecovery = (fx: Fixture) =>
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

type Hold = Effect.Success<ReturnType<typeof held>>;

/** Resumes each paused hold, and the edit that overtakes them once all entered. */
const overtakingResumes = (
  fx: Fixture,
  holds: readonly Hold[],
  edit: boolean,
) => {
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
  return Effect.all(
    [Effect.all(resumed, { concurrency: "unbounded" }), overtaking],
    { concurrency: "unbounded" },
  );
};

/** Resumes that cancel a paused recovery, then lose or win against an edit. */
export const resumeOvertaken = (fx: Fixture, resumes: number, edit: boolean) =>
  Effect.gen(function* () {
    const recovery = yield* pausedRecovery(fx);
    yield* fx.database.claimReadySessionRecovery(fx.sessionId);
    const holds = yield* Effect.all(
      Array.from({ length: resumes }, () => held(fx)),
    );
    const [, results] = yield* Effect.all(
      [
        scheduleResumedSession(recovery.services, fx.sessionId),
        Deferred.await(recovery.entered).pipe(
          Effect.andThen(overtakingResumes(fx, holds, edit)),
          Effect.ensuring(Deferred.succeed(recovery.gate, true)),
        ),
      ],
      { concurrency: 2 },
    );
    yield* TestClock.adjust("60 seconds");
    return { cancelled: recovery.cancelled(), resumed: results[0] };
  });

/**
 * Runs `work` while a relaunch to Codex holds the Session's fence, its drain
 * paused after its first cancel; answers both outcomes.
 */
export const whileFenced = <TValue, TError>(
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

export const sessionWrite = (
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

export const sendTurn = (fx: Fixture, commandId: string) =>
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

export const interruptTurn = (fx: Fixture, turnId: string) =>
  Effect.gen(function* () {
    const expectedRevision = yield* expectedRevisionOf(fx);
    return yield* executeTurnRequest(fx.services, {
      method: "turn.interrupt",
      parameters: { commandId: "cmd_interrupt", expectedRevision, turnId },
    });
  });

/** A late failure report from the runtime the Session ran before the switch. */
export const lateFailure = (fx: Fixture) =>
  Effect.gen(function* () {
    const first = fx.activations[0];
    if (first === undefined) return yield* Effect.die("A launch expected.");
    yield* first.input.onFailed("activation_failed", {
      code: "provider_unavailable",
      message: "Simulated late failure.",
    });
  });
