import { Clock, Data, Duration, Effect, FiberSet, Ref, Schedule } from "effect";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import type {
  ClaimedFire,
  ClaimFailure,
  DueClaims,
  FinishedFireSession,
  FireSettlement,
  RoutineDatabaseOperations,
} from "../index.js";
import type { PrecheckedFire, PrecheckVerdict } from "../precheck/index.js";

type FailureReason = Extract<FireSettlement, { outcome: "failed" }>["reason"];

/** The Session and first turn a launched fire created. */
export type LaunchedFire = {
  readonly sessionId: string;
  readonly turnId: string;
};

/** A launch that did not start a Session, with the typed reason the fire records. */
export class RoutineLaunchFailure extends Data.TaggedError(
  "RoutineLaunchFailure",
)<{ readonly reason: FailureReason }> {}

/** Starts one claimed fire's Session and sends its first turn. */
export type RoutineLaunch = (
  fire: ClaimedFire,
) => Effect.Effect<LaunchedFire, RoutineLaunchFailure>;

/** Stops a finished fire's Session so it gives its runtime slot back; it reports no failure. */
export type RoutineStop = (target: FinishedFireSession) => Effect.Effect<void>;

/** Runs a time fire's precheck before its launch and answers whether the fire runs. */
export type RoutinePrecheckRun = (
  fire: PrecheckedFire,
) => Effect.Effect<PrecheckVerdict>;

export type RoutineSchedulerInput = {
  readonly launch: RoutineLaunch;
  /** Absent on a Node with no contained script runner, where a fire with a precheck fails. */
  readonly precheck?: RoutinePrecheckRun;
  readonly stop: RoutineStop;
  readonly store: Pick<
    RoutineDatabaseOperations,
    | "claimDueRoutineFires"
    | "failStaleRoutineLaunches"
    | "finishedRoutineSessions"
    | "settleRoutineFire"
  >;
  readonly tickMilliseconds?: number;
};

export type RoutineScheduler = {
  /** Resolves once every launch in flight has settled. */
  readonly idle: Effect.Effect<void>;
  /** Marks leftover launches unknown, then claims due fires on every tick, until interrupted. */
  readonly run: Effect.Effect<never>;
  /** Claims and starts the launches due now, then stops finished Sessions; returns the count it claimed. */
  readonly tick: Effect.Effect<number>;
};

/** Launch attempts a tick makes, pending retries and fresh claims together; also the stops it makes. */
const ATTEMPT_LIMIT = 32;
/** How long a claimed fire waits for a full Node to admit it, by the Clock: under the shortest routine interval, so a wait never overlaps the next slot. */
const ADMISSION_WAIT_MILLISECONDS = 10 * 60_000;
export const DEFAULT_TICK_MILLISECONDS = 5000;

const logged =
  (event: string) =>
  (error: NodeRuntimeError): Effect.Effect<void> =>
    Effect.logWarning(
      `maia.node.${event}`,
      new Map<string, unknown>([["code", error.code]]),
    );

/** A routine whose claim failed stays due, so each tick reports it again. */
const claimSkipped = ({ code, routineId }: ClaimFailure) =>
  Effect.logWarning(
    "maia.node.routine_claim_skipped",
    new Map<string, unknown>([
      ["code", code],
      ["routineId", routineId],
    ]),
  );

/** A fire's launch attempt: a settlement, or `saturated` when a full Node asks the fire to wait. */
type Attempted = "saturated" | FireSettlement;

/** A claimed fire and the Clock time, in milliseconds, its wait for a full Node to admit it ends. */
type Waiting = {
  readonly deadline: number;
  readonly fire: ClaimedFire;
};

/** What the scheduler shares across ticks: the fires waiting for admission, oldest first. */
type Admission = {
  readonly every: Duration.Duration;
  readonly input: RoutineSchedulerInput;
  readonly waiting: Ref.Ref<readonly Waiting[]>;
};

/** A launch always ends in a settlement or a wait; a defect counts as a failed launch. */
const attemptLaunch = (
  input: RoutineSchedulerInput,
  fire: ClaimedFire,
): Effect.Effect<Attempted> =>
  Effect.suspend(() => input.launch(fire)).pipe(
    Effect.map((launched): Attempted => ({ outcome: "started", ...launched })),
    Effect.catch(({ reason }) =>
      Effect.succeed<Attempted>(
        reason === "saturated" ? reason : { outcome: "failed", reason },
      ),
    ),
    Effect.catchDefect(() =>
      Effect.succeed<Attempted>({ outcome: "failed", reason: "launch_failed" }),
    ),
  );

/**
 * The launch settles once. A store that cannot write the settlement gets the
 * write again every tick, never the launch, until the write lands or the fire is no
 * longer launching.
 */
const settle = (
  admission: Admission,
  fire: ClaimedFire,
  settlement: FireSettlement,
) =>
  Effect.suspend(() =>
    admission.input.store.settleRoutineFire(fire.fireId, settlement),
  ).pipe(
    Effect.tapError(logged("routine_fire_settle_failed")),
    Effect.retry({
      schedule: Schedule.spaced(admission.every),
      while: ({ code }) => code !== "storage_conflict",
    }),
    Effect.ignore,
  );

const SATURATED: FireSettlement = { outcome: "failed", reason: "saturated" };

/**
 * One launch attempt. It reads the Clock right before the launch and fails an
 * expired fire as `saturated` instead: the claim and the settlements of a tick
 * take time, so the sweep at the tick's start can be stale by now. A full Node
 * holds the same fire, with its Session, for a later tick's attempt until the
 * Node admits it or its deadline passes. The wait spends no other slot: the
 * routine already moved on, and overlap skips its next fire while this one
 * waits.
 */
const attempt = (admission: Admission, waiting: Waiting) =>
  Clock.currentTimeMillis.pipe(
    Effect.flatMap((now) =>
      now >= waiting.deadline
        ? settle(admission, waiting.fire, SATURATED)
        : attemptLaunch(admission.input, waiting.fire).pipe(
            Effect.flatMap((attempted) =>
              attempted === "saturated"
                ? Ref.update(admission.waiting, (queue) => [...queue, waiting])
                : settle(admission, waiting.fire, attempted),
            ),
          ),
    ),
  );

const NO_RUNNER: PrecheckVerdict = {
  outcome: "failed",
  reason: "precheck_failed",
};

/** A fire's precheck verdict; a fire without one runs, and a precheck that crashes fails it. */
const precheckOf = (
  input: RoutineSchedulerInput,
  fire: ClaimedFire,
): Effect.Effect<PrecheckVerdict> => {
  const { precheck } = fire;
  const run = input.precheck;
  if (precheck === undefined) return Effect.succeed("run");
  if (run === undefined) return Effect.succeed(NO_RUNNER);
  return Effect.suspend(() => run({ ...fire, precheck })).pipe(
    Effect.catchDefect(() => Effect.succeed(NO_RUNNER)),
  );
};

/**
 * A fresh claim runs its precheck once, then its first launch attempt; a fire
 * the precheck skips or fails settles without a launch. A retry after a full
 * Node reuses the verdict and never runs the precheck again.
 */
const precheckThenAttempt = (admission: Admission, waiting: Waiting) =>
  precheckOf(admission.input, waiting.fire).pipe(
    Effect.flatMap((verdict) =>
      verdict === "run"
        ? attempt(admission, waiting)
        : settle(admission, waiting.fire, verdict),
    ),
  );

/** The fires whose deadline has passed leave the queue; each fails as `saturated`. */
const failExpired = (
  admission: Admission,
  launches: FiberSet.FiberSet,
  now: number,
) =>
  Ref.modify(
    admission.waiting,
    (queue): [readonly Waiting[], readonly Waiting[]] => [
      queue.filter(({ deadline }) => deadline <= now),
      queue.filter(({ deadline }) => deadline > now),
    ],
  ).pipe(
    Effect.flatMap((expired) =>
      Effect.forEach(
        expired,
        ({ fire }) =>
          FiberSet.run(launches, settle(admission, fire, SATURATED)),
        { discard: true },
      ),
    ),
  );

/** The oldest `room` waiting fires leave the queue for another attempt. */
const takeRetries = (admission: Admission, room: number) =>
  Ref.modify(
    admission.waiting,
    (queue): [readonly Waiting[], readonly Waiting[]] => [
      queue.slice(0, room),
      queue.slice(room),
    ],
  );

/** A stop that crashes must not end the scheduler; the next tick tries again. */
const stopFinished = (
  input: RoutineSchedulerInput,
  launches: FiberSet.FiberSet,
) =>
  input.store.finishedRoutineSessions(ATTEMPT_LIMIT).pipe(
    Effect.flatMap((targets) =>
      Effect.forEach(
        targets,
        (target) =>
          FiberSet.run(
            launches,
            input.stop(target).pipe(Effect.catchCause(() => Effect.void)),
          ),
        { discard: true },
      ),
    ),
    Effect.catch(logged("routine_finished_sessions_failed")),
  );

const markStaleLaunches = (input: RoutineSchedulerInput) =>
  input.store.failStaleRoutineLaunches().pipe(
    Effect.flatMap((unknown) =>
      unknown === 0
        ? Effect.void
        : Effect.logWarning(
            "maia.node.routine_launches_unknown",
            new Map<string, unknown>([["fires", unknown]]),
          ),
    ),
    Effect.catch(logged("routine_stale_launch_failed")),
  );

const noClaims: DueClaims = { claimed: [], failed: [] };

/**
 * Due routines claim first, so a pending admission never delays one: a tick
 * claims at most `ATTEMPT_LIMIT` routines and a due routine starts within
 * ceil(due / `ATTEMPT_LIMIT`) ticks. Waiting fires retry with the rest of the
 * budget, oldest first.
 */
const claimDue = (admission: Admission): Effect.Effect<DueClaims> =>
  admission.input.store.claimDueRoutineFires(ATTEMPT_LIMIT).pipe(
    Effect.tap(({ failed }) =>
      Effect.forEach(failed, claimSkipped, { discard: true }),
    ),
    Effect.catch((error) =>
      logged("routine_claim_failed")(error).pipe(Effect.as(noClaims)),
    ),
  );

const tickOf = (admission: Admission, launches: FiberSet.FiberSet) =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    yield* failExpired(admission, launches, now);
    const { claimed } = yield* claimDue(admission);
    const retrying = yield* takeRetries(
      admission,
      ATTEMPT_LIMIT - claimed.length,
    );
    const fresh = claimed.map((fire): Waiting => ({
      deadline: now + ADMISSION_WAIT_MILLISECONDS,
      fire,
    }));
    yield* Effect.forEach(
      retrying,
      (waiting) => FiberSet.run(launches, attempt(admission, waiting)),
      { discard: true },
    );
    yield* Effect.forEach(
      fresh,
      (waiting) =>
        FiberSet.run(launches, precheckThenAttempt(admission, waiting)),
      { discard: true },
    );
    yield* stopFinished(admission.input, launches);
    return claimed.length;
  });

export const makeRoutineScheduler = Effect.fn("Routine.makeScheduler")(
  function* (input: RoutineSchedulerInput) {
    const launches = yield* FiberSet.make();
    const every = Duration.millis(
      input.tickMilliseconds ?? DEFAULT_TICK_MILLISECONDS,
    );
    const tick = tickOf(
      { every, input, waiting: yield* Ref.make<readonly Waiting[]>([]) },
      launches,
    );
    return {
      idle: FiberSet.awaitEmpty(launches),
      run: markStaleLaunches(input).pipe(
        Effect.andThen(tick.pipe(Effect.repeat(Schedule.spaced(every)))),
        Effect.andThen(Effect.never),
      ),
      tick,
    } satisfies RoutineScheduler;
  },
);
