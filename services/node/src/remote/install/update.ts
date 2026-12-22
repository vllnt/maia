import { Effect, type FileSystem } from "effect";

import type { InstallPlan, RootSpec } from "../host/index.js";

import { NodeDrain } from "./drain/index.js";
import {
  asNotReady,
  liveSessions,
  NodeHealth,
  recoverByRollback,
  type Releases,
  rollsBack,
  timed,
} from "./health/index.js";
import { rollbackHeld } from "./lifecycle/index.js";
import { assertNotPaused } from "./pause/index.js";
import { activateRelease, pruneReleases } from "./release.js";
import {
  afterRestore,
  markRestorePoint,
  restoreBeforeRollback,
  restoreTargetOf,
} from "./restore/index.js";
import { uploadRelease, verifyRelease } from "./staging.js";
import {
  logStep,
  RemoteInstallError,
  unitIsActive,
  withInstallLock,
} from "./step/index.js";

/** How to recover from a release that runs but never became ready. */
const recoveryFor = (plan: InstallPlan): string => {
  const target = `${plan.host} --root ${plan.root} --profile ${plan.profile}`;
  return plan.manifest.previous === undefined
    ? `${plan.service.unitName} stays enabled on ${plan.release.id}; maia-node remote uninstall ${target} removes it.`
    : `${plan.service.unitName} stays enabled on ${plan.release.id}; maia-node remote rollback ${target} returns to ${plan.manifest.previous}.`;
};

const awaitActivated = (plan: InstallPlan) =>
  Effect.service(NodeHealth).pipe(
    Effect.flatMap((health) =>
      health.awaitReady(plan.service, plan.release.maiaVersion),
    ),
    Effect.mapError((error) =>
      error.code === "reboot_unsafe"
        ? error
        : new RemoteInstallError({
            code: error.code,
            ...(error.detail === undefined ? {} : { detail: error.detail }),
            message: error.message,
            remedy: recoveryFor(plan),
          }),
    ),
  );

/**
 * The Sessions alive before the swap. A Node that does not answer (down, or a
 * first install) leaves nothing to compare.
 */
const sessionsBefore = (plan: InstallPlan) =>
  plan.mode === "upgrade"
    ? unitIsActive(plan.service.unitName).pipe(
        Effect.flatMap((active) =>
          active
            ? Effect.service(NodeHealth).pipe(
                Effect.flatMap((health) =>
                  health.listSessions(plan.service.launcherPath),
                ),
                Effect.map(liveSessions),
              )
            : Effect.succeed<readonly string[]>([]),
        ),
      )
    : Effect.succeed<readonly string[]>([]);

/** Runs a stage while updates are running, never while paused. */
const unlessPaused =
  (pauseFile: readonly string[] | string) =>
  <TValue, TError, TContext>(
    stage: Effect.Effect<TValue, TError, TContext>,
  ): Effect.Effect<
    TValue,
    RemoteInstallError | TError,
    FileSystem.FileSystem | TContext
  > =>
    assertNotPaused(pauseFile).pipe(Effect.andThen(stage));

/**
 * A restart that fails once the launcher, unit and manifest name the new
 * release leaves that release active but not running: a readiness failure.
 */
const activateOrNotReady = (plan: InstallPlan, nonce: string) =>
  activateRelease(plan, nonce).pipe(
    Effect.mapError((error) =>
      error.code === "step_failed" ? asNotReady(error) : error,
    ),
  );

/**
 * The part of an update that follows the swap, with the timings it adds. A
 * Node that is ready but would not survive a reboot still answers for its
 * Sessions first: a lost Session rolls back whatever the reboot check says.
 */
const swapAndSettle = (
  plan: InstallPlan,
  nonce: string,
  alive: readonly string[],
) =>
  Effect.gen(function* () {
    const [activation, activateMs] = yield* timed(
      activateOrNotReady(plan, nonce).pipe(logStep("swap")),
    );
    const health = yield* Effect.service(NodeHealth);
    const sessionsBack = health.awaitSessions(plan.service.launcherPath, alive);
    // The readiness step ends when the Sessions are back, so a lost Session
    // shows as a failed step before the rollback starts.
    const [ready, readyMs] = yield* Effect.gen(function* () {
      const awaited = yield* timed(
        awaitActivated(plan).pipe(
          Effect.tapError((error) =>
            error.code === "reboot_unsafe" ? sessionsBack : Effect.void,
          ),
        ),
      );
      yield* sessionsBack;
      return awaited;
    }).pipe(logStep("ready"));
    return { activateMs, activation, ready, readyMs };
  });

/**
 * Rechecks the Sessions that were alive before the update against the release
 * it returned to. The rollback already succeeded, so the report carries any
 * Session that did not come back beside it and never hides the rollback.
 */
const sessionsAfterRollback = (
  plan: InstallPlan,
  alive: readonly string[],
  to: string,
) =>
  Effect.service(NodeHealth).pipe(
    Effect.flatMap((health) =>
      health.awaitSessions(plan.service.launcherPath, alive),
    ),
    Effect.as({ to }),
    Effect.catch((error) => Effect.succeed({ sessions: error.message, to })),
  );

/** What an update acts on: the Sessions alive before it, its plan and its root. */
type UpdateTarget = {
  readonly alive: readonly string[];
  readonly plan: InstallPlan;
  readonly root: RootSpec;
};

/**
 * The automatic rollback: first the database restore, which fails closed
 * before anything changes, then the switch back to the previous release and
 * the check that the Sessions came back.
 */
const restoreAndRollBack = (
  target: UpdateTarget,
  nonce: string,
  releases: Releases,
) =>
  restoreBeforeRollback(restoreTargetOf(target.plan), nonce).pipe(
    Effect.flatMap((restore) =>
      rollbackHeld(
        {
          expectActive: target.plan.release.id,
          profile: target.plan.profile,
          root: target.root,
        },
        nonce,
      ).pipe(
        Effect.mapError((failure) => afterRestore(restore, failure, releases)),
        Effect.flatMap((report) =>
          sessionsAfterRollback(target.plan, target.alive, report.to),
        ),
        Effect.map((outcome) =>
          restore === undefined ? outcome : { ...outcome, restore },
        ),
      ),
    ),
    logStep("rollback"),
  );

/**
 * A failure after the swap leaves the new release active and not healthy. An
 * upgrade goes back to the previous release while it still holds the lock, so
 * no other install can slip in; a fresh install reports its own error.
 */
const failAfterSwap = (
  target: UpdateTarget,
  nonce: string,
  error: RemoteInstallError,
) => {
  const { plan } = target;
  const previous = plan.activeManifest.previous;
  if (plan.mode !== "upgrade" || previous === undefined || !rollsBack(error)) {
    return Effect.fail(error);
  }
  const releases = { from: plan.release.id, to: previous };
  return recoverByRollback(
    Effect.fail(asNotReady(error)),
    restoreAndRollBack(target, nonce, releases),
    releases,
  );
};

/** The swap and its health checks; a failure of either rolls an upgrade back. */
const swapOrRollBack = (target: UpdateTarget, nonce: string) =>
  swapAndSettle(target.plan, nonce, target.alive).pipe(
    Effect.catch((error) => failAfterSwap(target, nonce, error)),
  );

/** Uploads and verifies the release, takes the restore point, then drains an upgrade, none of it while paused. */
const stageRelease = (
  plan: InstallPlan,
  nonce: string,
  pauseFile: readonly string[] | string,
) =>
  Effect.gen(function* () {
    const gate = unlessPaused(pauseFile);
    const [, uploadMs] = yield* timed(
      gate(uploadRelease(plan, nonce).pipe(logStep("upload"))),
    );
    const [, verifyMs] = yield* timed(
      gate(verifyRelease(plan, nonce).pipe(logStep("verify"))),
    );
    // Before the drain: a locked database waits here, with no hold placed and
    // no Session snapshot taken. The version it reads does not change while the
    // Node runs.
    yield* gate(markRestorePoint(restoreTargetOf(plan), nonce));
    if (plan.mode === "upgrade") {
      const drain = yield* Effect.service(NodeDrain);
      yield* gate(drain(plan.service, nonce).pipe(logStep("drain")));
    }
    return { uploadMs, verifyMs };
  });

/**
 * Runs the update under the install lock, rollback included. Pruning runs
 * after the new release qualifies, outside the rollback handler.
 */
export const applyWithRollback = (
  root: RootSpec,
  plan: InstallPlan,
  pauseFile: readonly string[] | string,
) =>
  withInstallLock({ ...plan.lock, root: plan.root }, (nonce) =>
    Effect.gen(function* () {
      const { uploadMs, verifyMs } = yield* stageRelease(
        plan,
        nonce,
        pauseFile,
      );
      const alive = yield* sessionsBefore(plan);
      yield* assertNotPaused(pauseFile);
      const { activateMs, activation, ready, readyMs } = yield* swapOrRollBack(
        { alive, plan, root },
        nonce,
      );
      const pruned = yield* pruneReleases(plan, nonce).pipe(logStep("prune"));
      return {
        ...activation,
        pruned,
        ready,
        timings: { activateMs, readyMs, uploadMs, verifyMs },
      };
    }),
  );
