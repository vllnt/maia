import { Clock, Effect } from "effect";

import type { RemoteCommand } from "../../command/index.js";
import {
  type InstallPlan,
  renderRestoreStateScript,
  RESTORE_INCOMPLETE,
  rolledBackName,
  RUNTIME_FILE,
  type ServiceLocation,
} from "../../host/index.js";
import type { Releases } from "../health/index.js";
import { RemoteInstallError, runStep } from "../step/index.js";

import { outcomeOf } from "./outcome.js";

/** What the restore needs of an install: the root, the pinned runtime and the unit. */
export type RestoreTarget = {
  readonly root: string;
  readonly runtimeDirectory: string;
  readonly service: ServiceLocation;
};

export const restoreTargetOf = (plan: InstallPlan): RestoreTarget => ({
  root: plan.root,
  runtimeDirectory: plan.runtime.directory,
  service: plan.service,
});

const restoreRemedy = (kept: string) =>
  `The rollback did not run, and the unit may be stopped. Open the state directory's migration-backups folder. A folder named ${kept} there means the database was restored, so run 'maia-node remote rollback' to switch the release back. Without it the database is unchanged, and 'maia-node remote rollback' would switch the release back without restoring it. Keep the backups and any rolled-back-* folder until you have decided.`;

/** The undo of a failed restore stopped part way: the folder keeps the rest and does not show a restore. */
const incompleteRemedy = (kept: string, target: RestoreTarget) =>
  `The rollback did not run, the unit is stopped, and the database was not restored. Do not start the unit and do not run 'maia-node remote rollback'. The folder ${target.service.workingDirectory}/state/maia/state/<profile>/migration-backups/${kept} still holds a name for the live database and any write-ahead file that did not move back. Move maia.sqlite-wal and maia.sqlite-shm from that folder next to the live maia.sqlite, then remove the folder, before you start the unit. The folder's name does not mean the database was restored.`;

const restoredRemedy = (releases: Releases) =>
  `The database was restored and the unit is stopped. Check which release is active. If ${releases.from} is active, fix the reason above, then run 'maia-node remote rollback'; the database already matches ${releases.to}. If ${releases.to} is already active, do not run 'maia-node remote rollback', because it would switch back to ${releases.from}; start the unit and inspect its logs.`;

/**
 * A failure of the rollback itself. After a restore it says so and names the
 * way on, guarded by which release is active. Without one it keeps its
 * message and drops its remedy, so the generic rollback remedy applies.
 */
export const afterRestore = (
  restore: string | undefined,
  failure: RemoteInstallError,
  releases: Releases,
) =>
  new RemoteInstallError({
    code: failure.code,
    ...(failure.detail === undefined ? {} : { detail: failure.detail }),
    message:
      restore === undefined ? failure.message : `${failure.message} ${restore}`,
    ...(restore === undefined ? {} : { remedy: restoredRemedy(releases) }),
  });

/** A failed restore step as the rollback reports it: the incomplete undo gets its own remedy. */
const restoreFailure = (
  error: RemoteInstallError,
  kept: string,
  target: RestoreTarget,
) => {
  const message = error.detail ?? error.message;
  return new RemoteInstallError({
    code: "step_failed",
    message,
    remedy: message.includes(RESTORE_INCOMPLETE)
      ? incompleteRemedy(kept, target)
      : restoreRemedy(kept),
  });
};

/**
 * Restores the migration backup the update made, for the automatic rollback
 * inside the same install attempt. The result is a sentence for the report,
 * or nothing when the update did not migrate the database. A restore that
 * fails stops the rollback before it changes the release.
 */
export const restoreBeforeRollback = (
  target: RestoreTarget,
  nonce: string,
  /** True for a rollback after the install finished, which uses the restore point the last install left. */
  latest = false,
): Effect.Effect<string | undefined, RemoteInstallError, RemoteCommand> =>
  Clock.currentTimeMillis.pipe(
    Effect.map(rolledBackName),
    Effect.flatMap((kept) =>
      runStep(
        "Restore database",
        renderRestoreStateScript({
          kept,
          latest,
          nonce,
          root: target.root,
          runtime: `${target.runtimeDirectory}/bin/${RUNTIME_FILE}`,
          service: target.service,
        }),
      ).pipe(Effect.mapError((error) => restoreFailure(error, kept, target))),
    ),
    Effect.flatMap((result) => outcomeOf(result.stdout)),
  );
