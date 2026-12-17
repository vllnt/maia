import { createHash, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

import { Clock, Effect, Exit, Option, Ref, Scope, Semaphore } from "effect";

import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../../../storage/schema/index.js";
import {
  makeTurnAdmission,
  takeTurn,
  type TurnAdmission,
} from "../../admission/index.js";
import {
  asNodeRuntimeError,
  makeNodeRuntimeError,
  makeSaturatedError,
  type NodeRuntimeError,
} from "../../errors/index.js";

import {
  hasAdoption,
  hasAuthorizedSpawn,
  hasCodexAuthorizationRevocation,
  hasIntegrationAuthorizationRevocation,
  hasPiRpcAuthorizationRevocation,
  type ProcessLaunchAuthorization,
  type ProcessOwnerKind,
  type ProcessResourceLaunchRequest,
  processResourceManagerAdopt,
  processResourceManagerAuthorizedSpawn,
  processResourceManagerRevokeCodexAuthorization,
  processResourceManagerRevokeIntegrationAuthorization,
  processResourceManagerRevokePiRpcAuthorization,
  type ProcessResourceManagerService,
  type ProcessTreeContainment,
  type VendorLaunchAuthorization,
} from "./contract/index.js";
import {
  dispatchIntegrationPermit,
  integrationAuthorizationStoragePolicy,
  issueIntegrationPermit,
  listUnsettledPermits,
  settleIntegrationPermit,
  showIntegrationAuthorization,
  startIntegrationPermit,
  type VendorIntegration,
  type VendorOwnerKind,
} from "./integration-authorization/index.js";
import {
  suppliedVendorLaunchAuthorizations,
  vendorIntegrationForOwner,
  vendorLaunchAuthorizationGrant,
  vendorLaunchIntegrations,
} from "./launch/index.js";
import {
  checkProcessTreeContainment,
  decodeProcessTreeContainment,
  type ProcessTreeContainmentChecker,
} from "./tree/index.js";

type VendorLaunchOwner = {
  readonly commandId: string;
  readonly kind: VendorOwnerKind;
  readonly sessionId?: string;
  readonly workspaceId?: string;
};

type VendorPolicy = {
  readonly adapterVersion: string;
  readonly sandboxPolicyRevision: string;
  readonly vouchPolicyRevision: string;
};

type ShownAuthorization = NonNullable<
  ReturnType<typeof showIntegrationAuthorization>
>["authorization"];

const launchDenied = (): NodeRuntimeError =>
  makeNodeRuntimeError(
    "transport_failed",
    "The process consumer is not source-enabled.",
  );

const launchLocallyFenced = (): NodeRuntimeError =>
  makeNodeRuntimeError(
    "transport_failed",
    "The process consumer is locally fenced after a durable authorization failure.",
  );

const lateLaunch = (): NodeRuntimeError =>
  makeNodeRuntimeError(
    "deadline_exceeded",
    "The vendor process took too long to launch, so Maia did not start it. Try again.",
    true,
  );

const managerError = (message: string): NodeRuntimeError =>
  makeNodeRuntimeError("transport_failed", message);

type AuthorizationManagerRuntime = {
  readonly connection: Ref.Ref<HeldConnection>;
  readonly databasePath: string;
  readonly lifecycleFence: Ref.Ref<boolean>;
  readonly probeTurns: TurnAdmission;
  readonly semaphore: Semaphore.Semaphore;
};

/**
 * Where a read's probe waits for its turn. A probe is one short vendor
 * process per read. The probes that hold a turn at once number what the
 * store lets a probe kind hold unsettled (8), and a turn ends when its
 * durable permit settles, so a probe that got its turn always finds a permit
 * free. A probe past those waits: at most 24 wait, each at most 3 seconds,
 * which serves a burst of reads (a probe lives well under a second) and stays
 * inside the 15 seconds a client gives a read that launches a vendor process.
 * Past either bound the launch fails `saturated`, so 1,000 reads at once cost
 * 8 processes, 24 waiting fibers for at most 3 seconds, and 968 refusals that
 * touch no storage.
 */
const PROBE_TURNS = {
  places: 24,
  slots: integrationAuthorizationStoragePolicy.maxUnsettledPermitsPerOwnerKind,
  wait: "3 seconds",
} as const;

const probeLimitReached = (): NodeRuntimeError =>
  makeSaturatedError(
    "admission",
    "The integration authorization's read probes are all in use.",
  );

/** The Node clock's time, as every record of this store carries it. */
const clockIso: Effect.Effect<string> = Effect.map(
  Clock.currentTimeMillis,
  (millis) => new Date(millis).toISOString(),
);

const hashedSuffix = (value: string): string =>
  createHash("sha256").update(value).digest("hex").slice(0, 48);

const commandIdFor = (phase: string, seed: string): string =>
  `ia.${phase}.${hashedSuffix(seed)}`;

const requestDigestFor = (value: unknown): string =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

const storageFailure = (error: unknown, message: string): NodeRuntimeError =>
  asNodeRuntimeError(error, "storage_failed", message);

/** A command-scoped launch: a Codex probe or a Claude Code sign-in, bound to no Session. */
const commandScoped = (kind: ProcessOwnerKind): boolean =>
  kind === "claude-code-login" || kind === "codex-probe";

/** Probes and sign-ins carry a command; Sessions also bind their Session and Workspace. */
const vendorOwner = (
  integration: VendorIntegration,
  owner: ProcessResourceLaunchRequest["owner"],
): owner is ProcessResourceLaunchRequest["owner"] & VendorLaunchOwner => {
  if (vendorIntegrationForOwner(owner.kind) !== integration) return false;
  if (commandScoped(owner.kind)) return owner.commandId !== undefined;
  return (
    owner.commandId !== undefined &&
    owner.sessionId !== undefined &&
    owner.workspaceId !== undefined
  );
};

const openAuthorizationDatabase = (
  databasePath: string,
): Effect.Effect<DatabaseSync, NodeRuntimeError> =>
  Effect.flatMap(clockIso, (appliedAt) =>
    Effect.try({
      catch: (error) =>
        storageFailure(
          error,
          "Failed to open integration authorization storage.",
        ),
      try: () => {
        const database = new DatabaseSync(databasePath);
        configureDatabase(database);
        database.exec("PRAGMA busy_timeout = 2000;");
        applyMigrations(database, LATEST_SCHEMA_VERSION, appliedAt);
        return database;
      },
    }),
  );

const closeAuthorizationDatabase = (database: DatabaseSync) =>
  Effect.sync(() => {
    database.close();
  }).pipe(Effect.result, Effect.asVoid);

/**
 * The connection the manager keeps between operations. Opening one checks the
 * schema, and its first write syncs the log and its folder, all on the Node's
 * event loop; a launch, a probe and each settlement would pay that again. The
 * manager keeps the connection its last operation used while its scope is
 * open. The scope closes it under the operations' permit, so never under a
 * running operation; `kept` is then false and an operation after that, such
 * as a tree settling during shutdown, opens and closes its own.
 */
type HeldConnection = {
  readonly database: Option.Option<DatabaseSync>;
  readonly kept: boolean;
};

/** Open and outside a transaction, as one a failed rollback would leave it. */
const reusable = (database: DatabaseSync): boolean =>
  database.isOpen && !database.isTransaction;

const releaseHeldConnection = (connection: Ref.Ref<HeldConnection>) =>
  Ref.getAndSet(connection, { database: Option.none(), kept: false }).pipe(
    Effect.flatMap(({ database }) =>
      Option.match(database, {
        onNone: () => Effect.void,
        onSome: closeAuthorizationDatabase,
      }),
    ),
  );

/** Runs `use` alone on the kept connection, opening one when the manager keeps none. */
const withSerializedDatabase = <TValue>(
  runtime: AuthorizationManagerRuntime,
  use: (database: DatabaseSync) => Effect.Effect<TValue, NodeRuntimeError>,
): Effect.Effect<TValue, NodeRuntimeError> =>
  runtime.semaphore.withPermit(
    Effect.flatMap(Ref.get(runtime.connection), ({ database, kept }) =>
      Effect.acquireUseRelease(
        Option.match(database, {
          onNone: () => openAuthorizationDatabase(runtime.databasePath),
          onSome: Effect.succeed,
        }),
        use,
        (used) =>
          kept && reusable(used)
            ? Ref.set(runtime.connection, {
                database: Option.some(used),
                kept,
              })
            : Ref.set(runtime.connection, {
                database: Option.none(),
                kept,
              }).pipe(Effect.andThen(closeAuthorizationDatabase(used))),
      ),
    ),
  );

const showAuthorization = (
  database: DatabaseSync,
  integration: VendorIntegration,
): Effect.Effect<
  ReturnType<typeof showIntegrationAuthorization>,
  NodeRuntimeError
> =>
  Effect.try({
    catch: (error) =>
      storageFailure(error, "Failed to read integration authorization."),
    try: () => showIntegrationAuthorization(database, integration),
  });

const requireLocalFenceOpen = (
  runtime: AuthorizationManagerRuntime,
): Effect.Effect<void, NodeRuntimeError> =>
  Ref.get(runtime.lifecycleFence).pipe(
    Effect.flatMap((fenced) =>
      fenced ? Effect.fail(launchLocallyFenced()) : Effect.void,
    ),
  );

const isDurableLifecycleFailure = (error: NodeRuntimeError): boolean =>
  error.code === "resource_not_found" ||
  error.code === "storage_conflict" ||
  error.code === "storage_corrupt" ||
  error.code === "storage_failed";

const engageLocalFence = (
  runtime: AuthorizationManagerRuntime,
): Effect.Effect<void> => Ref.set(runtime.lifecycleFence, true);

/**
 * Runs one permit lifecycle step. A durable failure fences this manager: a
 * settlement the store could not take leaves a tree it no longer accounts
 * for. A start the store refused retryably (its clock is behind the latest
 * time it recorded) started nothing; it refuses that launch alone.
 */
const runLifecycleOperation = <TValue>(
  runtime: AuthorizationManagerRuntime,
  use: (database: DatabaseSync) => Effect.Effect<TValue, NodeRuntimeError>,
  step: "settle" | "start",
): Effect.Effect<TValue, NodeRuntimeError> =>
  withSerializedDatabase(runtime, use).pipe(
    Effect.catch((error) =>
      isDurableLifecycleFailure(error) && !(step === "start" && error.retryable)
        ? engageLocalFence(runtime).pipe(Effect.andThen(Effect.fail(error)))
        : Effect.fail(error),
    ),
  );

type LaunchRequestScope = {
  readonly integration: VendorIntegration;
  readonly owner: VendorLaunchOwner;
  readonly request: ProcessResourceLaunchRequest;
};

/** Admits the exact executable the active authorization of this vendor names. */
const resolveActiveAuthorization = Effect.fn(
  "VendorAuth.resolveActiveAuthorization",
)(function* (
  database: DatabaseSync,
  scope: LaunchRequestScope,
): Effect.fn.Return<ShownAuthorization, NodeRuntimeError> {
  const shown = yield* showAuthorization(database, scope.integration);
  const ownerKinds: readonly ProcessOwnerKind[] =
    shown?.authorization.ownerKinds ?? [];
  if (
    shown?.authorization.state !== "active" ||
    shown.authorization.executablePath !== scope.request.executable ||
    !ownerKinds.includes(scope.owner.kind)
  ) {
    return yield* Effect.fail(launchDenied());
  }
  return shown.authorization;
});

const issueRequestDigest = (
  input: LaunchRequestScope & { readonly policy: VendorPolicy },
): string =>
  requestDigestFor({
    owner: input.owner,
    phase: "issue",
    policy: input.policy,
    request: {
      arguments_: input.request.arguments_,
      executable: input.request.executable,
      workingDirectory: input.request.workingDirectory,
    },
  });

const issuePermitInput = (
  input: LaunchRequestScope & { readonly policy: VendorPolicy },
  recordedAt: string,
) => {
  const fenceId = `fence_${randomUUID().replaceAll("-", "")}`;
  return {
    commandId: commandIdFor(
      "issue",
      `${input.owner.commandId}:${input.owner.kind}:${input.request.executable}:${fenceId}`,
    ),
    fenceId,
    integration: input.integration,
    ownerKind: input.owner.kind,
    policy: input.policy,
    recordedAt,
    requestDigest: issueRequestDigest(input),
    scopeCommandId: input.owner.commandId,
    scopeSessionId: commandScoped(input.owner.kind)
      ? undefined
      : input.owner.sessionId,
  };
};

const issuePermit = Effect.fn("VendorAuth.issuePermit")(function* (
  database: DatabaseSync,
  input: LaunchRequestScope & { readonly policy: VendorPolicy },
) {
  const requestInput = issuePermitInput(input, yield* clockIso);
  return yield* Effect.try({
    catch: (error) =>
      storageFailure(error, "Failed to issue integration permit."),
    try: () => issueIntegrationPermit(database, requestInput).permit,
  });
});

type PermitTransitionInput = {
  readonly integration: VendorIntegration;
  readonly permitId: string;
  readonly policy: VendorPolicy;
  readonly revision: string;
};

const dispatchPermitInput = (
  input: PermitTransitionInput,
  recordedAt: string,
) => ({
  commandId: commandIdFor("dispatch", input.permitId),
  integration: input.integration,
  permitId: input.permitId,
  policy: input.policy,
  recordedAt,
  requestDigest: requestDigestFor({
    permitId: input.permitId,
    phase: "dispatch",
    policy: input.policy,
    revision: input.revision,
  }),
  revision: input.revision,
});

const dispatchPermit = Effect.fn("VendorAuth.dispatchPermit")(function* (
  database: DatabaseSync,
  input: PermitTransitionInput,
) {
  const requestInput = dispatchPermitInput(input, yield* clockIso);
  return yield* Effect.try({
    catch: (error) =>
      storageFailure(error, "Failed to dispatch integration permit."),
    try: () => dispatchIntegrationPermit(database, requestInput).permit,
  });
});

type PermitStartInput = PermitTransitionInput & {
  readonly containment?: ProcessTreeContainment;
  readonly processTreeId: string;
};

const startPermitInput = (input: PermitStartInput, recordedAt: string) => ({
  commandId: commandIdFor("start", `${input.permitId}:${input.processTreeId}`),
  ...(input.containment === undefined
    ? {}
    : { containmentJson: JSON.stringify(input.containment) }),
  integration: input.integration,
  permitId: input.permitId,
  policy: input.policy,
  processTreeId: input.processTreeId,
  recordedAt,
  requestDigest: requestDigestFor({
    ...(input.containment === undefined
      ? {}
      : { containment: input.containment }),
    permitId: input.permitId,
    phase: "start",
    policy: input.policy,
    processTreeId: input.processTreeId,
    revision: input.revision,
  }),
  revision: input.revision,
});

const startPermit = Effect.fn("VendorAuth.startPermit")(function* (
  database: DatabaseSync,
  input: PermitStartInput,
) {
  const requestInput = startPermitInput(input, yield* clockIso);
  const result = yield* Effect.try({
    catch: (error) =>
      storageFailure(error, "Failed to start integration permit."),
    try: () => startIntegrationPermit(database, requestInput),
  });
  if (result.permit.state !== "started") {
    return yield* Effect.fail(
      Date.parse(requestInput.recordedAt) >= Date.parse(result.permit.expiresAt)
        ? lateLaunch()
        : launchDenied(),
    );
  }
});

type SettlementReason =
  "cleanup_unknown" | "completed" | "failed" | "revoked_after_start";

const settlePermit = Effect.fn("VendorAuth.settlePermit")(function* (
  database: DatabaseSync,
  input: {
    readonly integration: VendorIntegration;
    readonly permitId: string;
    readonly reason: SettlementReason;
  },
) {
  const recordedAt = yield* clockIso;
  yield* Effect.try({
    catch: (error) =>
      storageFailure(error, "Failed to settle integration permit."),
    try: () =>
      settleIntegrationPermit(database, {
        commandId: commandIdFor("settle", `${input.permitId}:${input.reason}`),
        integration: input.integration,
        permitId: input.permitId,
        reason: input.reason,
        recordedAt,
        requestDigest: requestDigestFor({
          permitId: input.permitId,
          phase: "settle",
          reason: input.reason,
        }),
      }),
  });
});

const listRecoveryPermits = (database: DatabaseSync, revision: string) =>
  Effect.try({
    catch: (error) =>
      storageFailure(error, "Failed to query unsettled integration permits."),
    try: () =>
      listUnsettledPermits(
        database,
        revision,
        integrationAuthorizationStoragePolicy.maxUnsettledPermitsPerAuthorization,
      ),
  });

const issuedRecoveryReason = (
  expiresAt: string,
  nowMillis: number,
): "expired" | "failed" =>
  nowMillis >= Date.parse(expiresAt) ? "expired" : "failed";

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

const NANOS_PER_MILLI = 1_000_000n;

/** Milliseconds left until a deadline on the monotonic clock. */
const millisUntil = (deadlineNanos: bigint): Effect.Effect<number> =>
  Effect.map(Clock.monotonicTimeNanos, (now) =>
    Number((deadlineNanos - now) / NANOS_PER_MILLI),
  );

type RecoveryScope = {
  readonly checkContainment: ProcessTreeContainmentChecker;
  readonly database: DatabaseSync;
  readonly integration: VendorIntegration;
  readonly revision: string;
  /** This Node's start, on the monotonic clock: a wall clock step never moves a grace. */
  readonly startedAtNanos: bigint;
};

/** Settles an issued permit a previous Node left: it never ran a process. */
const settleIssuedInput = (
  scope: RecoveryScope,
  permitId: string,
  input: { readonly reason: "expired" | "failed"; readonly recordedAt: string },
) => ({
  commandId: commandIdFor("recover-issued", `${permitId}:${input.reason}`),
  integration: scope.integration,
  permitId,
  reason: input.reason,
  recordedAt: input.recordedAt,
  requestDigest: requestDigestFor({
    permitId,
    phase: "recover-issued",
    reason: input.reason,
    revision: scope.revision,
  }),
});

const recoverIssuedPermit = (
  scope: RecoveryScope,
  permit: { readonly expiresAt: string; readonly id: string },
) =>
  Effect.flatMap(clockIso, (recordedAt) =>
    Effect.try({
      catch: (error) =>
        storageFailure(
          error,
          "Failed to settle issued permit during recovery.",
        ),
      try: () =>
        settleIntegrationPermit(
          scope.database,
          settleIssuedInput(scope, permit.id, {
            reason: issuedRecoveryReason(
              permit.expiresAt,
              Date.parse(recordedAt),
            ),
            recordedAt,
          }),
        ),
    }),
  ).pipe(Effect.asVoid);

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
  deadlineNanos: bigint,
): Effect.Effect<boolean> =>
  Effect.flatMap(check, (result) =>
    result === "ended"
      ? Effect.succeed(true)
      : Effect.flatMap(millisUntil(deadlineNanos), (remaining) =>
          remaining <= 0
            ? Effect.succeed(false)
            : Effect.sleep(Math.min(CONTAINMENT_POLL_MILLIS, remaining)).pipe(
                Effect.andThen(treeEndedWithinGrace(check, deadlineNanos)),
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
  const deadlineNanos =
    scope.startedAtNanos +
    BigInt(containmentGraceMillis[containment.kind]) * NANOS_PER_MILLI;
  const ended = treeEndedWithinGrace(
    scope.checkContainment(containment),
    deadlineNanos,
  );
  return containment.kind === "windows_job"
    ? Effect.flatMap(millisUntil(deadlineNanos), (remaining) =>
        Effect.sleep(Math.max(0, remaining)),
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
  database: DatabaseSync,
  integration: VendorIntegration,
  recovery: Pick<RecoveryScope, "checkContainment" | "startedAtNanos">,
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

const recoverUnsettledPermits =
  (recovery: Pick<RecoveryScope, "checkContainment" | "startedAtNanos">) =>
  (database: DatabaseSync): Effect.Effect<void, NodeRuntimeError> =>
    Effect.forEach(
      vendorLaunchIntegrations,
      (integration) =>
        recoverIntegrationPermits(database, integration, recovery),
      { concurrency: 1, discard: true },
    );

const policyFromAuthorization = (authorization: {
  readonly adapterVersion: string;
  readonly sandboxPolicyRevision: string;
  readonly vouchPolicyRevision: string;
}): VendorPolicy => ({
  adapterVersion: authorization.adapterVersion,
  sandboxPolicyRevision: authorization.sandboxPolicyRevision,
  vouchPolicyRevision: authorization.vouchPolicyRevision,
});

type LaunchPermitContext = {
  readonly authorization: {
    readonly executablePath: string;
    readonly executableSha256: string;
    readonly ownerKinds: readonly ProcessOwnerKind[];
    readonly revision: string;
  };
  readonly integration: VendorIntegration;
  readonly permit: {
    readonly fenceId: string;
    readonly id: string;
  };
  readonly policy: VendorPolicy;
  readonly runtime: AuthorizationManagerRuntime;
  /** Runs after each settlement of the permit: it ends a probe's turn. */
  readonly settled: Effect.Effect<void>;
};

const settleLaunchPermit = (
  input: LaunchPermitContext,
  reason: SettlementReason,
) =>
  runLifecycleOperation(
    input.runtime,
    (database) =>
      settlePermit(database, {
        integration: input.integration,
        permitId: input.permit.id,
        reason,
      }),
    "settle",
  ).pipe(Effect.ensuring(input.settled));

const startLaunchPermit = (
  input: LaunchPermitContext,
  processTreeId: string,
  containment?: ProcessTreeContainment,
) =>
  runLifecycleOperation(
    input.runtime,
    (database) =>
      startPermit(database, {
        ...(containment === undefined ? {} : { containment }),
        integration: input.integration,
        permitId: input.permit.id,
        policy: input.policy,
        processTreeId,
        revision: input.authorization.revision,
      }),
    "start",
  );

const launchPermitCallbacks = (
  input: LaunchPermitContext,
): Pick<
  VendorLaunchAuthorization,
  "onLaunchFailed" | "onPreparedToStart" | "onTreeSettled"
> => ({
  onLaunchFailed: (reason) => settleLaunchPermit(input, reason),
  onPreparedToStart: (processTreeId, containment) =>
    startLaunchPermit(input, processTreeId, containment),
  onTreeSettled: (reason) => settleLaunchPermit(input, reason),
});

const vendorVouchTarget = (
  input: LaunchPermitContext,
): VendorLaunchAuthorization["vouchTarget"] => ({
  adapter: input.integration,
  adapterVersion: input.policy.adapterVersion,
  executablePath: input.authorization.executablePath,
  ownerKinds: input.authorization.ownerKinds,
  sandboxPolicyRevision: input.policy.sandboxPolicyRevision,
  sha256: input.authorization.executableSha256,
  vouchPolicyRevision: input.policy.vouchPolicyRevision,
});

const launchAuthorizationFromPermit = (
  input: LaunchPermitContext,
): ProcessLaunchAuthorization => {
  const callbacks = launchPermitCallbacks(input);
  return vendorLaunchAuthorizationGrant(input.integration, {
    authorizationRevision: input.authorization.revision,
    fenceId: input.permit.fenceId,
    onLaunchFailed: callbacks.onLaunchFailed,
    onPreparedToStart: callbacks.onPreparedToStart,
    onTreeSettled: callbacks.onTreeSettled,
    permitId: input.permit.id,
    policy: input.policy,
    vouchTarget: vendorVouchTarget(input),
  });
};

const issueAndDispatchPermit = Effect.fn("VendorAuth.issueAndDispatchPermit")(
  function* (
    database: DatabaseSync,
    input: LaunchRequestScope & {
      readonly authorization: LaunchPermitContext["authorization"];
      readonly policy: VendorPolicy;
    },
  ): Effect.fn.Return<LaunchPermitContext["permit"], NodeRuntimeError> {
    const permit = yield* issuePermit(database, input);
    const dispatch = yield* dispatchPermit(database, {
      integration: input.integration,
      permitId: permit.id,
      policy: input.policy,
      revision: input.authorization.revision,
    }).pipe(
      Effect.tapError(() =>
        settlePermit(database, {
          integration: input.integration,
          permitId: permit.id,
          reason: "failed",
        }).pipe(Effect.ignore),
      ),
    );
    if (dispatch.state !== "dispatching") {
      return yield* Effect.fail(launchDenied());
    }
    return dispatch;
  },
);

type VendorLaunch = {
  readonly integration: VendorIntegration;
  readonly request: ProcessResourceLaunchRequest;
  readonly settled: LaunchPermitContext["settled"];
};

const authorizeLaunchInDatabase = (
  database: DatabaseSync,
  input: LaunchRequestScope & Pick<LaunchPermitContext, "runtime" | "settled">,
): Effect.Effect<LaunchPermitContext, NodeRuntimeError> =>
  Effect.gen(function* () {
    yield* requireLocalFenceOpen(input.runtime);
    const authorization = yield* resolveActiveAuthorization(database, input);
    const policy = policyFromAuthorization(authorization);
    const permit = yield* issueAndDispatchPermit(database, {
      ...input,
      authorization,
      policy,
    });
    return {
      authorization,
      integration: input.integration,
      permit,
      policy,
      runtime: input.runtime,
      settled: input.settled,
    };
  });

const authorizeVendorLaunch = Effect.fn("VendorAuth.authorizeLaunch")(
  function* (
    runtime: AuthorizationManagerRuntime,
    input: VendorLaunch,
  ): Effect.fn.Return<LaunchPermitContext, NodeRuntimeError> {
    const owner = input.request.owner;
    if (!vendorOwner(input.integration, owner))
      return yield* Effect.fail(launchDenied());
    return yield* withSerializedDatabase(runtime, (database) =>
      authorizeLaunchInDatabase(database, { ...input, owner, runtime }),
    );
  },
);

/**
 * Settles failed the permit of a launch that ended before any start. The base
 * manager refuses some launches before it has a tree to settle (its capacity,
 * the launch authority), and a caller can leave first: such a permit stayed
 * `dispatching`, and counted against its bound, until the next Node start. As
 * in recovery, a dispatching permit never reached START, so no process ran. A
 * permit the manager started or settled is no longer dispatching: it stays the
 * manager's.
 */
const settleUnstartedPermit = (input: LaunchPermitContext) =>
  runLifecycleOperation(
    input.runtime,
    (database) =>
      listRecoveryPermits(database, input.authorization.revision).pipe(
        Effect.flatMap((permits) =>
          permits.some(
            ({ id, state }) =>
              id === input.permit.id && state === "dispatching",
          )
            ? settlePermit(database, {
                integration: input.integration,
                permitId: input.permit.id,
                reason: "failed",
              })
            : Effect.void,
        ),
      ),
    "settle",
  ).pipe(Effect.ignore, Effect.ensuring(input.settled));

const spawnWithVendorAuthorization = (
  manager: ProcessResourceManagerService,
  runtime: AuthorizationManagerRuntime,
  input: VendorLaunch,
) =>
  Effect.gen(function* () {
    if (!hasAuthorizedSpawn(manager)) {
      return yield* Effect.fail(
        managerError(
          "The native process manager does not accept private authorization.",
        ),
      );
    }
    return yield* Effect.acquireUseRelease(
      authorizeVendorLaunch(runtime, input),
      (permit) =>
        manager[processResourceManagerAuthorizedSpawn](
          input.request,
          launchAuthorizationFromPermit(permit),
        ),
      (permit, exit) =>
        Exit.isFailure(exit) ? settleUnstartedPermit(permit) : Effect.void,
    );
  });

/**
 * Launches a read's probe in its turn. The turn has its own scope, closed by
 * the settlement that makes the probe's permit terminal, or by a launch that
 * failed or that its caller left: it outlives the read's scope by the moment
 * the tree takes to settle, and nothing else holds it.
 */
const spawnProbeInTurn = (
  manager: ProcessResourceManagerService,
  runtime: AuthorizationManagerRuntime,
  launch: Omit<VendorLaunch, "settled">,
) =>
  Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const turn = yield* Scope.make();
      const settled = Scope.close(turn, Exit.void);
      const admitted = yield* restore(takeTurn(runtime.probeTurns)).pipe(
        Scope.provide(turn),
        Effect.onError(() => settled),
      );
      if (!admitted) {
        yield* settled;
        return yield* Effect.fail(probeLimitReached());
      }
      return yield* restore(
        spawnWithVendorAuthorization(manager, runtime, { ...launch, settled }),
      ).pipe(Effect.onError(() => settled));
    }),
  );

const piRpcManagerCapabilities = (manager: ProcessResourceManagerService) => {
  const revoke = hasPiRpcAuthorizationRevocation(manager)
    ? manager[processResourceManagerRevokePiRpcAuthorization]
    : undefined;
  const spawn = hasAuthorizedSpawn(manager)
    ? manager[processResourceManagerAuthorizedSpawn]
    : undefined;
  return {
    ...(revoke === undefined
      ? {}
      : { [processResourceManagerRevokePiRpcAuthorization]: revoke }),
    ...(spawn === undefined
      ? {}
      : {
          [processResourceManagerAuthorizedSpawn]: (
            request: ProcessResourceLaunchRequest,
            authorization?: ProcessLaunchAuthorization,
          ) =>
            (request.owner.kind === "pi-rpc-probe" ||
              request.owner.kind === "pi-rpc-session") &&
            authorization?.piRpc !== undefined &&
            suppliedVendorLaunchAuthorizations(authorization).length === 0
              ? spawn(request, authorization)
              : Effect.fail(launchDenied()),
        }),
  };
};

const vendorRevocationCapabilities = (
  manager: ProcessResourceManagerService,
) => {
  const revokeCodex = hasCodexAuthorizationRevocation(manager)
    ? manager[processResourceManagerRevokeCodexAuthorization]
    : undefined;
  const revokeIntegration = hasIntegrationAuthorizationRevocation(manager)
    ? manager[processResourceManagerRevokeIntegrationAuthorization]
    : undefined;
  return {
    ...(revokeCodex === undefined
      ? {}
      : { [processResourceManagerRevokeCodexAuthorization]: revokeCodex }),
    ...(revokeIntegration === undefined
      ? {}
      : {
          [processResourceManagerRevokeIntegrationAuthorization]:
            revokeIntegration,
        }),
  };
};

/** Taking a kept Terminal back launches nothing, so it needs no authorization and passes through. */
const adoptionCapability = (manager: ProcessResourceManagerService) =>
  hasAdoption(manager)
    ? { [processResourceManagerAdopt]: manager[processResourceManagerAdopt] }
    : {};

const authorizationManagerService = (
  manager: ProcessResourceManagerService,
  runtime: AuthorizationManagerRuntime,
) => ({
  ...adoptionCapability(manager),
  ...piRpcManagerCapabilities(manager),
  ...vendorRevocationCapabilities(manager),
  activeCount: manager.activeCount,
  health: manager.health,
  refresh: manager.refresh,
  spawn: (request: ProcessResourceLaunchRequest) => {
    const integration = vendorIntegrationForOwner(request.owner.kind);
    if (integration === undefined) return manager.spawn(request);
    return request.owner.kind === "codex-probe"
      ? spawnProbeInTurn(manager, runtime, { integration, request })
      : spawnWithVendorAuthorization(manager, runtime, {
          integration,
          request,
          settled: Effect.void,
        });
  },
});

const withVendorIntegrationDatabase = Effect.fn(
  "VendorAuth.withIntegrationDatabase",
)(function* (input: {
  readonly checkContainment: ProcessTreeContainmentChecker;
  readonly databasePath: string;
  readonly manager: ProcessResourceManagerService;
}) {
  const semaphore = yield* Semaphore.make(1);
  const runtime: AuthorizationManagerRuntime = {
    connection: yield* Effect.acquireRelease(
      Ref.make<HeldConnection>({ database: Option.none(), kept: true }),
      (connection) => semaphore.withPermit(releaseHeldConnection(connection)),
    ),
    databasePath: input.databasePath,
    lifecycleFence: yield* Ref.make(false),
    probeTurns: makeTurnAdmission(PROBE_TURNS),
    semaphore,
  };
  const startedAtNanos = yield* Clock.monotonicTimeNanos;
  yield* withSerializedDatabase(
    runtime,
    recoverUnsettledPermits({
      checkContainment: input.checkContainment,
      startedAtNanos,
    }),
  );
  return authorizationManagerService(input.manager, runtime);
});

/**
 * Routes every vendor CLI launch (Codex, Claude Code) through that vendor's
 * active integration authorization and a single-dispatch durable permit.
 */
export const withVendorIntegrationAuthorization = (input: {
  /** Checks a recorded tree after a crash; tests supply a deterministic one. */
  readonly checkContainment?: ProcessTreeContainmentChecker;
  readonly databasePath: string;
  readonly enabled: boolean;
  readonly manager: ProcessResourceManagerService;
}): Effect.Effect<
  ProcessResourceManagerService,
  NodeRuntimeError,
  Scope.Scope
> =>
  input.enabled
    ? withVendorIntegrationDatabase({
        checkContainment: input.checkContainment ?? checkProcessTreeContainment,
        databasePath: input.databasePath,
        manager: input.manager,
      })
    : Effect.succeed(input.manager);

export const withCodexIntegrationAuthorization =
  withVendorIntegrationAuthorization;
