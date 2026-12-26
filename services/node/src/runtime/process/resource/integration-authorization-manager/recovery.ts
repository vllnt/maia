import { Clock, Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../errors/index.js";
import type { ProcessTreeContainment } from "../contract/index.js";
import {
  settleIntegrationPermit,
  type VendorIntegration,
} from "../integration-authorization/index.js";
import { vendorLaunchIntegrations } from "../launch/index.js";
import {
  decodeProcessTreeContainment,
  type ProcessTreeContainmentChecker,
} from "../tree/index.js";

import { commandIdFor, nowIso, requestDigestFor } from "./commands.js";
import type { AuthorizationDatabase } from "./connection.js";
import { storageFailure } from "./errors.js";
import {
  listRecoveryPermits,
  settlePermit,
  showAuthorization,
} from "./permits.js";

const issuedRecoveryReason = (expiresAt: string): "expired" | "failed" =>
  Date.parse(nowIso()) >= Date.parse(expiresAt) ? "expired" : "failed";

/**
 * The longest a previous host takes to end its tree once its Node died, by
 * where it kept it: the macOS host notices within 100 ms (its parent changes
 * or its control pipe closes), gives SIGTERM 1 second and then kills; the
 * Linux host's cleanup and its reaper's drain take at most 8 seconds; a
 * Windows host's job ends with its last handle, within its cleanup window. A
 * cooperative Linux target has no host: it ends once it reads the end of the
 * input its Node held, which the macOS host's grace also covers.
 */
const containmentGraceMillis = {
  ["darwin_process_group"]: 5000,
  ["linux_cgroup_parent"]: 8000,
  ["linux_process_group"]: 5000,
  ["windows_job"]: 8000,
} as const satisfies Record<ProcessTreeContainment["kind"], number>;

const CONTAINMENT_POLL_MILLIS = 100;

type RecoveryScope = {
  readonly checkContainment: ProcessTreeContainmentChecker;
  readonly database: AuthorizationDatabase;
  readonly integration: VendorIntegration;
  readonly revision: string;
  readonly startedAtMillis: number;
};

const recoverIssuedPermit = (
  scope: RecoveryScope,
  permit: { readonly expiresAt: string; readonly id: string },
) => {
  const reason = issuedRecoveryReason(permit.expiresAt);
  return Effect.try({
    catch: (error) =>
      storageFailure(error, "Failed to settle issued permit during recovery."),
    try: () =>
      settleIntegrationPermit(scope.database, {
        commandId: commandIdFor("recover-issued", `${permit.id}:${reason}`),
        integration: scope.integration,
        permitId: permit.id,
        reason,
        recordedAt: nowIso(),
        requestDigest: requestDigestFor({
          permitId: permit.id,
          phase: "recover-issued",
          reason,
          revision: scope.revision,
        }),
      }),
  }).pipe(Effect.asVoid);
};

const ensureRecoverySetMatches = (
  permits: readonly unknown[],
  unsettledCount: number,
) =>
  permits.length === unsettledCount
    ? Effect.void
    : Effect.fail(
        makeNodeRuntimeError(
          "storage_conflict",
          "The integration permit recovery set is inconsistent.",
        ),
      );

/**
 * Checks the recorded tree until it has ended or the previous host's grace
 * has passed, counted from this Node's start: a host may still be ending it.
 */
const treeEndedWithinGrace = (
  check: Effect.Effect<"alive" | "ended" | "unknown">,
  deadlineMillis: number,
): Effect.Effect<boolean> =>
  Effect.flatMap(check, (result) =>
    result === "ended"
      ? Effect.succeed(true)
      : Effect.flatMap(Clock.currentTimeMillis, (now) =>
          now >= deadlineMillis
            ? Effect.succeed(false)
            : Effect.sleep(
                Math.min(CONTAINMENT_POLL_MILLIS, deadlineMillis - now),
              ).pipe(
                Effect.andThen(treeEndedWithinGrace(check, deadlineMillis)),
              ),
        ),
  );

/**
 * Whether a started permit's tree ended, by its record. The restarted Node
 * cannot observe a Windows host's death, so it asks about the job once the
 * host's grace has passed.
 */
const startedTreeEnded = (
  scope: RecoveryScope,
  containment: ProcessTreeContainment,
): Effect.Effect<boolean> => {
  const deadlineMillis =
    scope.startedAtMillis + containmentGraceMillis[containment.kind];
  const ended = treeEndedWithinGrace(
    scope.checkContainment(containment),
    deadlineMillis,
  );
  return containment.kind === "windows_job"
    ? Effect.flatMap(Clock.currentTimeMillis, (now) =>
        Effect.sleep(Math.max(0, deadlineMillis - now)),
      ).pipe(Effect.andThen(ended))
    : ended;
};

/**
 * Recovery runs once, when the Node starts and owns no process tree yet. A
 * dispatching permit never reached START, so its suspended process never ran
 * and it settles as failed. A started permit settles as failed when the
 * record of where its host kept the tree shows that tree ended; no record,
 * a survivor or a check that cannot decide keeps it fenced as
 * cleanup_unknown for a person to inspect and remove.
 */
const recoverPermit = (
  scope: RecoveryScope,
  permit: {
    readonly containmentJson?: string;
    readonly expiresAt: string;
    readonly id: string;
    readonly state: string;
  },
) => {
  const settle = (reason: "cleanup_unknown" | "failed") =>
    settlePermit(scope.database, {
      integration: scope.integration,
      permitId: permit.id,
      reason,
    });
  if (permit.state === "dispatching") return settle("failed");
  if (permit.state !== "started") return recoverIssuedPermit(scope, permit);
  const containment =
    permit.containmentJson === undefined
      ? undefined
      : decodeProcessTreeContainment(permit.containmentJson);
  if (containment === undefined) return settle("cleanup_unknown");
  return startedTreeEnded(scope, containment).pipe(
    Effect.flatMap((ended) => settle(ended ? "failed" : "cleanup_unknown")),
  );
};

const recoverIntegrationPermits = Effect.fn(
  "VendorAuth.recoverIntegrationPermits",
)(function* (
  database: AuthorizationDatabase,
  integration: VendorIntegration,
  recovery: Pick<RecoveryScope, "checkContainment" | "startedAtMillis">,
): Effect.fn.Return<void, NodeRuntimeError> {
  const shown = yield* showAuthorization(database, integration);
  if (shown === undefined) return;
  const unsettledCount =
    shown.activeUnsettledPermits + shown.revokingUnsettledPermits;
  if (unsettledCount === 0) return;
  const scope: RecoveryScope = {
    ...recovery,
    database,
    integration,
    revision: shown.authorization.revision,
  };
  const permits = yield* listRecoveryPermits(database, scope.revision);
  yield* ensureRecoverySetMatches(permits, unsettledCount);
  yield* Effect.all(
    permits.map((permit) => recoverPermit(scope, permit)),
    { concurrency: 1, discard: true },
  );
});

export const recoverUnsettledPermits =
  (recovery: Pick<RecoveryScope, "checkContainment" | "startedAtMillis">) =>
  (database: AuthorizationDatabase): Effect.Effect<void, NodeRuntimeError> =>
    Effect.forEach(
      vendorLaunchIntegrations,
      (integration) =>
        recoverIntegrationPermits(database, integration, recovery),
      { concurrency: 1, discard: true },
    );
