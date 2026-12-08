import { Clock, Effect } from "effect";

import {
  keyValues,
  type LocalRestoreStep,
  refusalReason,
  renderLocalCheckDatabaseScript,
  renderLocalMarkRestorePointScript,
  renderLocalRestoreStateScript,
  rolledBackName,
} from "../../remote/host/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";

/** What a shell script printed and how it ended. */
export type ScriptResult = {
  readonly exitCode: number;
  readonly stderr: string;
  readonly stdout: string;
};

/** Runs one shell script with `sh -c`; the release code passes its own process runner. */
export type RunScript = (
  name: string,
  script: string,
) => Effect.Effect<ScriptResult, NodeRuntimeError>;

/** The migration backup a switch back restores, and the schema version it holds. */
export type PlannedRestore = {
  readonly backup: string;
  readonly schemaVersion: number;
};

const BACKUP_NAME = /^migration-v\d{1,6}-[a-f0-9]{32}\.sqlite$/u;
const VERSION = /^\d{1,9}$/u;

const refused = (message: string) =>
  makeNodeRuntimeError("release_refused", message);

/** A script that refused, in Maia's words: the closed reason it named, or its exit status. */
const scriptFailure = (what: string, result: ScriptResult) =>
  refused(
    `${what} failed: ${refusalReason(result.exitCode, result.stderr) ?? `the script exited ${String(result.exitCode)}`}`,
  );

/**
 * Before a switch from `from` to `to`, records where the profile's data
 * stands: its schema version and the migration backups that exist. A build
 * that migrates the data at its first start leaves a backup beside them, and
 * a later switch back to `from` restores that one. A failure changes nothing.
 */
export const markRestorePoint = (
  run: RunScript,
  step: LocalRestoreStep & { readonly from: string; readonly to: string },
): Effect.Effect<void, NodeRuntimeError> =>
  run("restore point", renderLocalMarkRestorePointScript(step)).pipe(
    Effect.flatMap((result) =>
      result.exitCode === 0
        ? Effect.void
        : Effect.fail(
            scriptFailure(
              `Taking the restore point of profile data before the switch to ${step.to}`,
              result,
            ),
          ),
    ),
  );

/** Why a switch back to `release` cannot restore the data, by the reason the check printed. */
const UNRESTORABLE: ReadonlyMap<string, string> = new Map([
  [
    "database_gone",
    "the profile database existed at the restore point and is gone now",
  ],
  [
    "many_databases",
    "more than one profile database exists, so Maia cannot tell which one migrated",
  ],
  [
    "migrated",
    "the migration backup of the data from before the switch is missing",
  ],
  [
    "no_marker",
    "no complete restore point records where the data stood before the switch",
  ],
  [
    "no_version",
    "the schema version of the data, now or at the restore point, did not answer",
  ],
  ["other_release", "the restore point records a switch from another version"],
  [
    "unchanged",
    "the data is not above the schema version the restore point recorded, so no backup of this switch applies",
  ],
]);

const unrestorable = (release: string, reason: string) =>
  refused(
    `The data of this profile is newer than ${release} can read, and Maia cannot restore it: ${UNRESTORABLE.get(reason) ?? "the check gave an answer Maia does not know"}. Nothing was changed. The migration backups stay in the profile's state directory, under migration-backups.`,
  );

/**
 * For a switch back to `release` whose build cannot read the data: the
 * backup the switch away from it left, read without changing anything. No
 * restore point, no backup, or any other doubt refuses, and nothing changes.
 */
export const planRestore = (
  run: RunScript,
  step: LocalRestoreStep & { readonly release: string },
): Effect.Effect<PlannedRestore, NodeRuntimeError> =>
  run("restore check", renderLocalCheckDatabaseScript(step)).pipe(
    Effect.flatMap((result) => {
      if (result.exitCode !== 0) {
        return Effect.fail(
          scriptFailure(
            `Checking the restore point for ${step.release}`,
            result,
          ),
        );
      }
      const values = keyValues(result.stdout);
      const backup = values.get("backup") ?? "";
      const marked = values.get("marked") ?? "";
      return BACKUP_NAME.test(backup) && VERSION.test(marked)
        ? Effect.succeed({ backup, schemaVersion: Number(marked) })
        : Effect.fail(
            unrestorable(
              step.release,
              values.get("restore") === "none"
                ? "unchanged"
                : (values.get("reason") ?? ""),
            ),
          );
    }),
  );

/**
 * Puts the planned backup back in place of the data the newer build
 * migrated, before the switch back to `release` commits. The replaced data
 * and its write-ahead files stay in `migration-backups/rolled-back-<time>`.
 * Returns the sentence the switch reports.
 */
export const restoreBackup = (
  run: RunScript,
  step: LocalRestoreStep & {
    readonly planned: PlannedRestore;
    readonly release: string;
  },
): Effect.Effect<string, NodeRuntimeError> =>
  Effect.gen(function* () {
    const kept = rolledBackName(yield* Clock.currentTimeMillis);
    const result = yield* run(
      "restore",
      renderLocalRestoreStateScript({ ...step, kept }),
    );
    const what = `Restoring the data of the profile for ${step.release}`;
    if (result.exitCode !== 0) {
      return yield* Effect.fail(scriptFailure(what, result));
    }
    const values = keyValues(result.stdout);
    if (
      values.get("restore") !== "restored" ||
      values.get("backup") !== step.planned.backup
    ) {
      return yield* Effect.fail(
        unrestorable(step.release, values.get("reason") ?? ""),
      );
    }
    return `The data was restored from migration-backups/${step.planned.backup}; the data the newer build migrated is kept in migration-backups/${kept}.`;
  });
