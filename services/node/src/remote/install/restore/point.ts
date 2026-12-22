import { Effect } from "effect";

import type { RemoteCommand } from "../../command/index.js";
import {
  type BusyBound,
  renderMarkRestorePointScript,
  RESTORE_POINT_BUSY,
  RUNTIME_FILE,
} from "../../host/index.js";
import { logStep, RemoteInstallError, runStep } from "../step/index.js";

import type { RestoreTarget } from "./restore.js";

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
