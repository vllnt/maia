import { Effect } from "effect";

import type { RemoteCommand } from "../../command/index.js";
import {
  type InstallManifest,
  planRollback,
  releaseVersionOf,
  renderActivateScript,
  type RootSpec,
  type ServiceDefinition,
} from "../../host/index.js";
import { NodeHealth, type ReadyReport, timed } from "../health/index.js";
import { requireDatabaseOpens } from "../restore/index.js";
import {
  type RemoteInstallError,
  runStep,
  withInstallLock,
} from "../step/index.js";

import {
  type Installed,
  lockOf,
  notInstalled,
  probeInstalled,
  restoreTargetFor,
} from "./installed.js";

export type RollbackReport = {
  readonly from: string;
  readonly ready: ReadyReport;
  readonly readyMs: number;
  readonly to: string;
};

const activateTarget = (
  installed: Installed,
  target: {
    readonly manifest: InstallManifest;
    readonly service: ServiceDefinition;
  },
  nonce: string,
) => {
  const active = target.manifest.active ?? "";
  return runStep(
    "Activate",
    renderActivateScript({
      ...target,
      description: `Maia Node ${target.manifest.profile}`,
      nonce,
      root: installed.facts.root,
    }),
  ).pipe(
    Effect.andThen(
      timed(
        Effect.service(NodeHealth).pipe(
          Effect.flatMap((health) =>
            health.awaitReady(target.service, releaseVersionOf(active)),
          ),
        ),
      ),
    ),
  );
};

const requireActive = (installed: Installed, expected: string | undefined) =>
  expected === undefined || installed.manifest.active === expected
    ? Effect.void
    : Effect.fail(
        notInstalled(
          installed.facts,
          `The active release is not ${expected}, so there is nothing to roll back from.`,
        ),
      );

type RollbackInput = {
  /** Refuses to roll back unless this release is the active one. */
  readonly expectActive?: string;
  readonly profile: string;
  readonly root: RootSpec;
};

/**
 * Points the service back at the previous release, for a caller that holds
 * the install lock under `nonce`.
 */
export const rollbackHeld = (
  input: RollbackInput,
  nonce: string,
): Effect.Effect<RollbackReport, RemoteInstallError, RemoteCommand> =>
  Effect.gen(function* () {
    const installed = yield* probeInstalled(input);
    yield* requireActive(installed, input.expectActive);
    const target = planRollback(installed.facts);
    if (target._tag === "Blocked") {
      return yield* Effect.fail(notInstalled(installed.facts, target.message));
    }
    const [ready, readyMs] = yield* activateTarget(installed, target, nonce);
    return {
      from: target.manifest.previous ?? "",
      ready,
      readyMs,
      to: target.manifest.active ?? "",
    };
  });

/** Without a previous release the rollback itself says so. */
const requirePreviousOpens = (installed: Installed, nonce: string) => {
  const { previous } = installed.manifest;
  return previous === undefined
    ? Effect.void
    : requireDatabaseOpens(restoreTargetFor(installed), nonce, previous);
};

/**
 * Points the service back at the previous release (its files stay installed
 * and activation re-verifies them) and waits for that Node to be ready. It
 * never restores a database backup, so before it changes anything it refuses
 * when the previous release cannot open the database.
 */
export const rollbackRemoteNode = (
  input: RollbackInput,
): Effect.Effect<RollbackReport, RemoteInstallError, RemoteCommand> =>
  probeInstalled(input).pipe(
    Effect.flatMap((installed) =>
      withInstallLock(lockOf(installed), (nonce) =>
        requireActive(installed, input.expectActive).pipe(
          Effect.andThen(requirePreviousOpens(installed, nonce)),
          Effect.andThen(rollbackHeld(input, nonce)),
        ),
      ),
    ),
  );
