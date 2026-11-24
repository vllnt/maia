import { Clock, Effect } from "effect";

import type { RemoteCommand } from "../command/index.js";
import {
  type BusyBound,
  type InstallPlan,
  renderCheckDatabaseScript,
  renderMarkRestorePointScript,
  renderRestoreStateScript,
  RESTORE_INCOMPLETE,
  RESTORE_POINT_BUSY,
  RUNTIME_FILE,
  type ServiceLocation,
} from "../host/index.js";

import { RemoteInstallError } from "./error.js";
import type { Releases } from "./recovery.js";
import { logStep } from "./step-log.js";
import { keyValues, runStep } from "./steps.js";

const BACKUP_NAME = /^migration-v\d{1,6}-[a-f0-9]{32}\.sqlite$/u;
const KEPT_NAME = /^rolled-back-\d{8}T\d{6}Z$/u;
const STATE_NAME = /^[A-Za-z0-9_-]{1,128}$/u;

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

const UNSAFE_REMEDY =
  "The rollback did not run and the unit is stopped, so the new release stays active. Do not run 'maia-node remote rollback' yet: the previous release may not open this database. Check the database's schema version against the previous release, or restore a backup you trust, before you switch releases, or fix the new release.";

/** `no_marker` returns before the restore stops anything, so the new release may still be running. */
const NO_MARKER_REMEDY =
  "The rollback did not run and nothing here stopped the unit, so the new release may still be running and writing to the database. Do not run 'maia-node remote rollback' yet: the previous release may not open this database. Stop the unit yourself before any database repair, check the database's schema version against the previous release, or restore a backup you trust, then switch releases, or fix the new release.";

const restoredRemedy = (releases: Releases) =>
  `The database was restored and the unit is stopped. Check which release is active. If ${releases.from} is active, fix the reason above, then run 'maia-node remote rollback'; the database already matches ${releases.to}. If ${releases.to} is already active, do not run 'maia-node remote rollback', because it would switch back to ${releases.from}; start the unit and inspect its logs.`;

const VERSION = /^\d{1,9}$/u;
const KIND_COUNT = /^[a-z][a-z0-9._-]{0,63}:\d{1,9}$/u;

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

/**
 * The database stayed locked through the whole bound: the update stops here,
 * before any hold, swap or restart, and the next try runs it again. `busy`
 * keeps the updater from recording a failed attempt or a repair.
 */
const restorePointBusy = () =>
  new RemoteInstallError({
    code: "busy",
    message: `${RESTORE_POINT_BUSY} The new release was not activated.`,
    remedy:
      "Run the update again; the updater tries again on its next run. If the database stays locked, find the process that holds it.",
  });

/**
 * Takes the restore point, before the drain. A host that cannot take it still
 * updates; its automatic rollback then fails closed, because the restore
 * cannot tell whether the update migrated the database. A database that
 * stays locked is the exception: the update stops before the drain or activation.
 */
export const markRestorePoint = (
  target: RestoreTarget,
  nonce: string,
  busy?: BusyBound,
): Effect.Effect<void, RemoteInstallError, RemoteCommand> =>
  runStep(
    "Mark restore point",
    renderMarkRestorePointScript({
      ...(busy === undefined ? {} : { busy }),
      nonce,
      root: target.root,
      runtime: `${target.runtimeDirectory}/bin/${RUNTIME_FILE}`,
      workingDirectory: target.service.workingDirectory,
    }),
  ).pipe(
    // Logs before the catch below drops a failure, so the log shows the step's real outcome.
    logStep("restore-point"),
    Effect.asVoid,
    Effect.catch((error) =>
      (error.detail ?? error.message).includes(RESTORE_POINT_BUSY)
        ? Effect.fail(restorePointBusy())
        : Effect.void,
    ),
  );

/**
 * What the new release wrote after the backup, as the host counted it: never
 * left out. A count Maia cannot read says so and points at the kept database.
 */
const writtenNote = (stdout: string): string => {
  const written = keyValues(stdout).get("written") ?? "";
  if (!VERSION.test(written)) {
    return " Maia could not count what was written after that backup; the kept database holds it.";
  }
  if (written === "0") return " Nothing was written after that backup.";
  const kinds = stdout
    .split("\n")
    .filter((line) => line.startsWith("type="))
    .map((line) => line.slice("type=".length))
    .filter((kind) => KIND_COUNT.test(kind));
  return ` ${written} journal events were written after that backup${kinds.length === 0 ? "" : ` (${kinds.join(", ")})`}; they stay in the kept database.`;
};

const restoredNote = (stdout: string): string => {
  const values = keyValues(stdout);
  const backup = values.get("backup") ?? "";
  const kept = values.get("kept") ?? "";
  const state = values.get("state") ?? "";
  if (
    !BACKUP_NAME.test(backup) ||
    !KEPT_NAME.test(kept) ||
    !STATE_NAME.test(state)
  ) {
    return "The database was restored; the host reported names Maia does not know.";
  }
  const others = stdout
    .split("\n")
    .filter((line) => line.startsWith("other="))
    .map((line) => line.slice("other=".length))
    .filter((name) => BACKUP_NAME.test(name));
  const newer =
    others.length === 0
      ? ""
      : ` Newer backups left in place: ${others.join(", ")}.`;
  return `The database was restored from ${backup}; the database the new release migrated is kept in state/maia/state/${state}/migration-backups/${kept}.${newer}${writtenNote(stdout)}`;
};

const UNSAFE_MESSAGES: ReadonlyMap<string, string> = new Map([
  [
    "database_gone",
    "The profile database existed at the restore point and is gone now, so the previous release would start on an empty one.",
  ],
  [
    "many_databases",
    "More than one profile database exists, so the restore cannot tell which one the update migrated.",
  ],
  [
    "no_marker",
    "The restore point is missing or incomplete, so the restore cannot tell whether the update migrated the database.",
  ],
  [
    "no_version",
    "The schema version of the database, before the update or now, is unknown, so the restore cannot tell whether the update migrated it.",
  ],
]);

/** The restore cannot show that the database matches the previous release: the rollback must not run. */
const unsafeFailure = (stdout: string) => {
  const values = keyValues(stdout);
  const marked = values.get("marked") ?? "";
  const live = values.get("live") ?? "";
  const known =
    VERSION.test(marked) && VERSION.test(live)
      ? `The update changed the database schema version from ${marked} to ${live} and left no backup of the old one.`
      : undefined;
  return new RemoteInstallError({
    code: "step_failed",
    message:
      UNSAFE_MESSAGES.get(values.get("reason") ?? "") ??
      known ??
      "The restore cannot show that the database matches the previous release.",
    remedy:
      values.get("reason") === "no_marker" ? NO_MARKER_REMEDY : UNSAFE_REMEDY,
  });
};

const outcomeOf = (stdout: string) => {
  const values = keyValues(stdout);
  if (values.get("restore") === "unsafe")
    return Effect.fail(unsafeFailure(stdout));
  return Effect.succeed(
    values.get("restore") === "restored" ? restoredNote(stdout) : undefined,
  );
};

/** The folder name for a restore at `millis`: `rolled-back-<YYYYMMDDTHHMMSSZ>`, UTC. */
const keptNameAt = (millis: number): string =>
  `rolled-back-${new Date(millis)
    .toISOString()
    .replaceAll(/[-:]/gu, "")
    .replace(/\.\d{3}Z$/u, "Z")}`;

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
    Effect.map(keptNameAt),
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

/** Why the check cannot show the previous release opens the database. */
const UNKNOWN_REASONS: ReadonlyMap<string, string> = new Map([
  ["many_databases", "more than one profile database exists"],
  [
    "no_marker",
    "the restore point the last install left is missing or incomplete",
  ],
  [
    "no_version",
    "the schema version of the database, now or at the restore point, did not answer",
  ],
]);

const MANUAL_NEVER_RESTORES =
  "'maia-node remote rollback' only switches the release and never restores the database.";

const UPDATER_RESTORES =
  " To restore a backup and then switch the release, run 'maia node update rollback <node>': it previews, asks you to confirm, and the next update run restores the backup and switches.";

/** The sentence for a refused rollback: the database is newer, or Maia cannot tell. */
const checkMessage = (
  values: ReadonlyMap<string, string>,
  previous: string,
): string => {
  const marked = values.get("marked") ?? "";
  const live = values.get("live") ?? "";
  const reason = values.get("reason") ?? "";
  return reason === "migrated" && VERSION.test(marked) && VERSION.test(live)
    ? `The database is at schema ${live}, and the previous release ${previous} last ran it at schema ${marked}, so it would not start.`
    : `Maia cannot show that the previous release ${previous} opens this database: ${UNKNOWN_REASONS.get(reason) ?? "the host's answer was not one Maia knows"}.`;
};

/** Where the migration backups are, and this update's file, in the names Maia knows. */
const backupLocation = (
  values: ReadonlyMap<string, string>,
  workingDirectory: string,
): string => {
  const state = values.get("state") ?? "";
  if (!STATE_NAME.test(state)) return "";
  const folder = `${workingDirectory}/state/maia/state/${state}/migration-backups/`;
  const backup = values.get("backup") ?? "";
  return BACKUP_NAME.test(backup)
    ? ` The backup of this update is ${folder}${backup}.`
    : ` The migration backups are in ${folder}.`;
};

/**
 * The refusal for what the check script printed, or nothing for `restore=none`.
 * Any other answer refuses. A name the host printed reaches the text when it
 * matches a known pattern.
 */
export const databaseRefusal = (
  stdout: string,
  previous: string,
  workingDirectory: string,
): RemoteInstallError | undefined => {
  const values = keyValues(stdout);
  return values.get("restore") === "none"
    ? undefined
    : new RemoteInstallError({
        code: "step_failed",
        message: `${checkMessage(values, previous)} The rollback did not run and nothing was changed.`,
        remedy: `${MANUAL_NEVER_RESTORES}${backupLocation(values, workingDirectory)}${UPDATER_RESTORES}`,
      });
};

/**
 * Under the install lock, before a rollback that switches the release changes
 * anything: refuses when the previous release cannot open the database. The
 * step stops, writes and moves nothing.
 */
export const requireDatabaseOpens = (
  target: RestoreTarget,
  nonce: string,
  previous: string,
): Effect.Effect<void, RemoteInstallError, RemoteCommand> =>
  runStep(
    "Check database",
    renderCheckDatabaseScript({
      nonce,
      root: target.root,
      runtime: `${target.runtimeDirectory}/bin/${RUNTIME_FILE}`,
      service: target.service,
    }),
  ).pipe(
    Effect.flatMap(({ stdout }) => {
      const refusal = databaseRefusal(
        stdout,
        previous,
        target.service.workingDirectory,
      );
      return refusal === undefined ? Effect.void : Effect.fail(refusal);
    }),
  );
