import { Effect } from "effect";

import type { RemoteCommand } from "../../command/index.js";
import { renderCrashLedgerScript, type RootSpec } from "../../host/index.js";
import { afterRestore, restoreBeforeRollback } from "../restore/index.js";
import {
  type RemoteInstallError,
  runStep,
  withInstallLock,
} from "../step/index.js";

import {
  type Installed,
  locationOf,
  lockOf,
  probeInstalled,
  restoreTargetFor,
} from "./installed.js";
import { rollbackHeld } from "./rollback.js";

type CrashInput = {
  readonly profile: string;
  readonly root: RootSpec;
};

/**
 * The crashes the unit's supervisor recorded since the last switch of
 * release, as epoch seconds on the host. A Node installed before the unit
 * recorded crashes has none.
 */
export const readCrashes = (
  input: CrashInput,
): Effect.Effect<readonly number[], RemoteInstallError, RemoteCommand> =>
  probeInstalled(input).pipe(
    Effect.flatMap((installed) =>
      runStep(
        "Crash ledger",
        renderCrashLedgerScript(locationOf(installed).service.workingDirectory),
      ),
    ),
    Effect.map(({ stdout }) =>
      stdout
        .split("\n")
        .filter((line) => line.startsWith("crash="))
        .map((line) => Number(line.slice("crash=".length))),
    ),
  );

export type CrashRollback = {
  readonly from: string;
  /** What the database restore did, with the writes kept aside; absent when the update left the database alone. */
  readonly restore?: string;
  readonly to: string;
};

const restoreThenSwitch = (
  input: CrashInput,
  installed: Installed,
  nonce: string,
) => {
  const releases = {
    from: installed.manifest.active ?? "",
    to: installed.manifest.previous ?? "",
  };
  return restoreBeforeRollback(restoreTargetFor(installed), nonce, true).pipe(
    Effect.flatMap((restore) =>
      rollbackHeld({ ...input, expectActive: releases.from }, nonce).pipe(
        Effect.mapError((failure) => afterRestore(restore, failure, releases)),
        Effect.map(({ from, to }): CrashRollback => ({
          from,
          to,
          ...(restore === undefined ? {} : { restore }),
        })),
      ),
    ),
  );
};

/**
 * Returns a Node that crashed after its update to the previous release. Under
 * the install lock it restores the database backup the update made, keeping
 * the database the new release wrote (and naming what it wrote after the
 * backup), then switches the release back. A restore that cannot show the
 * database matches the previous release fails before the release changes.
 */
export const rollbackAfterCrashes = (
  input: CrashInput,
): Effect.Effect<CrashRollback, RemoteInstallError, RemoteCommand> =>
  probeInstalled(input).pipe(
    Effect.flatMap((installed) =>
      withInstallLock(lockOf(installed), (nonce) =>
        restoreThenSwitch(input, installed, nonce),
      ),
    ),
  );
