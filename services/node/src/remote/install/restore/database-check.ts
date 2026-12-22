import { Effect } from "effect";

import type { RemoteCommand } from "../../command/index.js";
import {
  keyValues,
  renderCheckDatabaseScript,
  RUNTIME_FILE,
} from "../../host/index.js";
import { RemoteInstallError, runStep } from "../step/index.js";

import { BACKUP_NAME, STATE_NAME, VERSION } from "./outcome.js";
import type { RestoreTarget } from "./restore.js";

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
