import type { Session } from "@maiaos/protocol";
import { Effect, Fiber, Ref } from "effect";

import { readAutoResumeLimit } from "../../configuration/index.js";
import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import {
  type AutoResumeOperation,
  type AutoResumeOutcome,
  type AutoResumeRequest,
  logAutoResumeOutcome,
} from "../resume/index.js";
import {
  type SessionLaunchGate,
  sessionRuntimePolicy,
} from "../runtime/index.js";

/**
 * Reads the cap. Call it before the start settles any cut turn, so an invalid
 * setting stops the start before any turn changes. A limit of 0 turns
 * automatic resumes off.
 */
export const planAutoResume = Effect.fn("Session.planAutoResume")(
  function* (): Effect.fn.Return<AutoResumeRequest, NodeRuntimeError> {
    return { limit: yield* readAutoResumeLimit };
  },
);

/** The start left the Session for the person: their answer, or the request's expiry, resumes it. */
const waits = (outcome: AutoResumeOutcome): boolean =>
  outcome.outcome !== "resumed" && outcome.reason === "waiting_on_person";

/** The Session goes on, now or once its open request settles. */
const continues = (outcome: AutoResumeOutcome): boolean =>
  outcome.outcome !== "skipped" || waits(outcome);

/** The cut turns whose requests stay open, and those of them that wait for the person. */
export type CutTurnsKept = {
  readonly continuing: ReadonlySet<string>;
  readonly waiting: ReadonlySet<string>;
};

const turnsWhere = (
  outcomes: readonly AutoResumeOutcome[],
  keep: (outcome: AutoResumeOutcome) => boolean,
): ReadonlySet<string> =>
  new Set(
    outcomes.flatMap((outcome) => (keep(outcome) ? [outcome.turnId] : [])),
  );

/**
 * Continues each turn the stop cut as the same turn, first in its Session's
 * queue with a resume note for its runtime, within the plan's cap. Call it
 * before the start settles in-flight turns: a turn it does not continue stays
 * in flight for that settle. It reads durable state alone, so it works after
 * the process that held the turn has ended. A Session it leaves cut waits for
 * `maia session resume` or a new turn. It answers the cut turns whose requests
 * stay open: continued; with no resume, behind a queued message, which runs
 * as written; or waiting for a person, whose answer, or the request's expiry,
 * resumes the turn.
 */
export const resumeSessionsCut = Effect.fn("Session.resumeSessionsCut")(
  function* (
    database: { readonly resumeCutSessions: AutoResumeOperation },
    plan: AutoResumeRequest,
  ): Effect.fn.Return<CutTurnsKept, NodeRuntimeError> {
    const outcomes = yield* database.resumeCutSessions(plan);
    yield* Effect.forEach(outcomes, logAutoResumeOutcome, { discard: true });
    return {
      continuing: turnsWhere(outcomes, continues),
      waiting: turnsWhere(outcomes, waits),
    };
  },
);

/** The Node database operations a resume's restore uses. */
type RecoveryDatabase = {
  readonly inPlaceSwitch: {
    readonly refuseHeld: (
      sessionId: string,
    ) => Effect.Effect<void, NodeRuntimeError>;
  };
  readonly launches: SessionLaunchGate;
  readonly listSessionActivations: (
    status: "recovering",
    limit: number,
  ) => Effect.Effect<
    readonly { readonly sessionId: string; readonly updatedAt: string }[],
    NodeRuntimeError
  >;
  readonly showSession: (
    sessionId: string,
  ) => Effect.Effect<
    { readonly session: Pick<Session, "state"> },
    NodeRuntimeError
  >;
};

/** What a resume's drain hands back: its launches, and its restore on failure. */
export type ResumeRecovery = {
  readonly launches: RecoveryDatabase["launches"];
  readonly restoreOnError: <TValue, TError>(
    self: Effect.Effect<TValue, TError>,
  ) => Effect.Effect<TValue, TError>;
};

/** The resume that drains nothing restores nothing. */
const noResumeRecovery = (
  database: Pick<RecoveryDatabase, "launches">,
): ResumeRecovery => ({
  launches: database.launches,
  restoreOnError: (self) => self,
});

/** A resume with nothing to drain and no recovery to restore. */
export const noResumeDrain = (
  database: Pick<RecoveryDatabase, "launches">,
) => ({ drain: Effect.void, recovery: noResumeRecovery(database) });

/** The recovery cycle a Session is in: its recovering activation's last write. */
const recoveryCycle = (database: RecoveryDatabase, sessionId: string) =>
  database
    .listSessionActivations(
      "recovering",
      sessionRuntimePolicy.maximumSupportedActiveSessions,
    )
    .pipe(
      Effect.map(
        (recovering) =>
          recovering.find((activation) => activation.sessionId === sessionId)
            ?.updatedAt,
      ),
    );

/** The recovery cycle a resume read before its drain, and whether its drain ended that cycle's launch. */
type RecoveryRead = {
  readonly cycle?: string;
  readonly ended: Ref.Ref<boolean>;
};

/**
 * Whether the recovery a failed resume cancelled stays the Session's current
 * one: the same recovering activation, unwritten since the resume read it,
 * and the Session still recovering. A switch's fence, a stop and another
 * restore each write that activation, so none of them leaves it current.
 * Answers true once, for the resume whose cancel newly ended that launch.
 */
const stillCurrent = (
  database: RecoveryDatabase,
  sessionId: string,
  { cycle, ended }: RecoveryRead,
) =>
  Effect.gen(function* () {
    if (!(yield* Ref.getAndSet(ended, false)) || cycle === undefined)
      return false;
    if ((yield* recoveryCycle(database, sessionId)) !== cycle) return false;
    const { session } = yield* database.showSession(sessionId);
    return session.state === "recovering";
  }).pipe(
    Effect.uninterruptible,
    Effect.orElseSucceed(() => false),
  );

/**
 * The Session's launches, noting when a cancel ends one no earlier cancel
 * had. Of the cancel, `unwanted` alone stays interruptible: once the gate
 * ends a launch, the resume notes it before an interruption lands, so the
 * restore sees it.
 */
const notingLaunches = (
  launches: RecoveryDatabase["launches"],
  ended: Ref.Ref<boolean>,
): RecoveryDatabase["launches"] => ({
  ...launches,
  cancel: (sessionId, unwanted) =>
    Effect.uninterruptibleMask((restore) =>
      launches
        .cancel(sessionId, restore(unwanted))
        .pipe(
          Effect.tap((count) =>
            count > 0 ? Ref.set(ended, true) : Effect.void,
          ),
        ),
    ),
});

/**
 * Opens a fresh resume's drain. A switch holding the fence refuses it,
 * retryably, before anything stops. The drain's launches note whether it
 * ended a recovery launch no earlier cancel had; when the resume then fails
 * or an interruption ends it (an edit overtook it, or its drain or commit
 * failed),
 * `restoreOnError` schedules that recovery again while it stays current, so
 * the Session never stays recovering with no launch. The decision runs
 * uninterruptibly; the schedule runs detached and interruptible, off the
 * failing resume's fiber, so a stop can still cancel the launch it starts,
 * and the failing resume answers once the schedule ends.
 */
export const openResumeRecovery = Effect.fn("Session.openResumeRecovery")(
  function* (
    database: RecoveryDatabase,
    sessionId: string,
    schedule: Effect.Effect<void, NodeRuntimeError>,
  ) {
    yield* database.inPlaceSwitch.refuseHeld(sessionId);
    const cycle = yield* recoveryCycle(database, sessionId);
    const read: RecoveryRead = {
      ...(cycle === undefined ? {} : { cycle }),
      ended: yield* Ref.make(false),
    };
    const restore = stillCurrent(database, sessionId, read).pipe(
      Effect.flatMap((current) =>
        current
          ? Effect.forkDetach(
              Effect.interruptible(schedule.pipe(Effect.ignore)),
            ).pipe(Effect.flatMap(Fiber.await), Effect.asVoid)
          : Effect.void,
      ),
    );
    const recovery: ResumeRecovery = {
      launches: notingLaunches(database.launches, read.ended),
      restoreOnError: (self) => self.pipe(Effect.onError(() => restore)),
    };
    return recovery;
  },
);
