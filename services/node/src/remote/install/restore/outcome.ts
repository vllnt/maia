import { Effect } from "effect";

import { keyValues } from "../../host/index.js";
import { RemoteInstallError } from "../step/index.js";

export const BACKUP_NAME = /^migration-v\d{1,6}-[a-f0-9]{32}\.sqlite$/u;
const KEPT_NAME = /^rolled-back-\d{8}T\d{6}Z$/u;
export const STATE_NAME = /^[A-Za-z0-9_-]{1,128}$/u;

const UNSAFE_REMEDY =
  "The rollback did not run and the unit is stopped, so the new release stays active. Do not run 'maia-node remote rollback' yet: the previous release may not open this database. Check the database's schema version against the previous release, or restore a backup you trust, before you switch releases, or fix the new release.";

/** `no_marker` returns before the restore stops anything, so the new release may still be running. */
const NO_MARKER_REMEDY =
  "The rollback did not run and nothing here stopped the unit, so the new release may still be running and writing to the database. Do not run 'maia-node remote rollback' yet: the previous release may not open this database. Stop the unit yourself before any database repair, check the database's schema version against the previous release, or restore a backup you trust, then switch releases, or fix the new release.";

export const VERSION = /^\d{1,9}$/u;
const KIND_COUNT = /^[a-z][a-z0-9._-]{0,63}:\d{1,9}$/u;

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

export const outcomeOf = (stdout: string) => {
  const values = keyValues(stdout);
  if (values.get("restore") === "unsafe")
    return Effect.fail(unsafeFailure(stdout));
  return Effect.succeed(
    values.get("restore") === "restored" ? restoredNote(stdout) : undefined,
  );
};
