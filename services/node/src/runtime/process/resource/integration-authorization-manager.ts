import { createHash, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

import { Effect, Ref, type Scope, Semaphore } from "effect";

import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../../../storage/migrations.js";
import {
  asNodeRuntimeError,
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../errors.js";

import type {
  CodexLaunchAuthorization,
  ProcessLaunchAuthorization,
  ProcessResourceLaunchRequest,
  ProcessResourceManagerService,
} from "./contract.js";
import {
  dispatchCodexIntegrationPermit,
  issueCodexIntegrationPermit,
  listCodexUnsettledPermits,
  settleCodexIntegrationPermit,
  showCodexIntegrationAuthorization,
  startCodexIntegrationPermit,
} from "./integration-authorization/index.js";
import {
  hasAuthorizedSpawn,
  hasCodexAuthorizationRevocation,
  hasPiRpcAuthorizationRevocation,
  processResourceManagerAuthorizedSpawn,
  processResourceManagerRevokeCodexAuthorization,
  processResourceManagerRevokePiRpcAuthorization,
} from "./internal-spawn.js";

type CodexLaunchOwner =
  | {
      readonly commandId: string;
      readonly kind: "codex-probe";
    }
  | {
      readonly commandId: string;
      readonly kind: "codex-session";
      readonly sessionId: string;
      readonly workspaceId: string;
    };

type CodexPolicy = {
  readonly adapterVersion: string;
  readonly sandboxPolicyRevision: string;
  readonly vouchPolicyRevision: string;
};

type ShownCodexAuthorization = NonNullable<
  ReturnType<typeof showCodexIntegrationAuthorization>
>["authorization"];

const codexDenied = (): NodeRuntimeError =>
  makeNodeRuntimeError(
    "transport_failed",
    "The process consumer is not source-enabled.",
  );

const codexLocallyFenced = (): NodeRuntimeError =>
  makeNodeRuntimeError(
    "transport_failed",
    "The process consumer is locally fenced after a durable authorization failure.",
  );

const managerError = (message: string): NodeRuntimeError =>
  makeNodeRuntimeError("transport_failed", message);

type AuthorizationManagerRuntime = {
  readonly databasePath: string;
  readonly lifecycleFence: Ref.Ref<boolean>;
  readonly semaphore: Semaphore.Semaphore;
};

const nowIso = (): string => new Date().toISOString();

const hashedSuffix = (value: string): string =>
  createHash("sha256").update(value).digest("hex").slice(0, 48);

const commandIdFor = (phase: string, seed: string): string =>
  `ia.${phase}.${hashedSuffix(seed)}`;

const requestDigestFor = (value: unknown): string =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

const storageFailure = (error: unknown, message: string): NodeRuntimeError =>
  asNodeRuntimeError(error, "storage_failed", message);

const codexOwner = (
  owner: ProcessResourceLaunchRequest["owner"],
): owner is CodexLaunchOwner => {
  if (owner.kind === "codex-probe") {
    return owner.commandId !== undefined;
  }
  if (owner.kind === "codex-session") {
    return (
      owner.commandId !== undefined &&
      owner.sessionId !== undefined &&
      owner.workspaceId !== undefined
    );
  }
  return false;
};

const openAuthorizationDatabase = (
  databasePath: string,
): Effect.Effect<DatabaseSync, NodeRuntimeError> =>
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
      applyMigrations(database, LATEST_SCHEMA_VERSION, nowIso());
      return database;
    },
  });

const closeAuthorizationDatabase = (database: DatabaseSync) =>
  Effect.sync(() => {
    database.close();
  }).pipe(Effect.result, Effect.asVoid);

const withAuthorizationDatabase = <TValue>(
  databasePath: string,
  use: (database: DatabaseSync) => Effect.Effect<TValue, NodeRuntimeError>,
): Effect.Effect<TValue, NodeRuntimeError> =>
  Effect.acquireUseRelease(
    openAuthorizationDatabase(databasePath),
    use,
    closeAuthorizationDatabase,
  );

const withSerializedDatabase = <TValue>(
  runtime: AuthorizationManagerRuntime,
  use: (database: DatabaseSync) => Effect.Effect<TValue, NodeRuntimeError>,
): Effect.Effect<TValue, NodeRuntimeError> =>
  runtime.semaphore.withPermit(
    withAuthorizationDatabase(runtime.databasePath, use),
  );

const showAuthorization = (
  database: DatabaseSync,
): Effect.Effect<
  ReturnType<typeof showCodexIntegrationAuthorization>,
  NodeRuntimeError
> =>
  Effect.try({
    catch: (error) =>
      storageFailure(error, "Failed to read integration authorization."),
    try: () => showCodexIntegrationAuthorization(database),
  });

const requireLocalFenceOpen = (
  runtime: AuthorizationManagerRuntime,
): Effect.Effect<void, NodeRuntimeError> =>
  Ref.get(runtime.lifecycleFence).pipe(
    Effect.flatMap((fenced) =>
      fenced ? Effect.fail(codexLocallyFenced()) : Effect.void,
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

const runLifecycleOperation = <TValue>(
  runtime: AuthorizationManagerRuntime,
  use: (database: DatabaseSync) => Effect.Effect<TValue, NodeRuntimeError>,
): Effect.Effect<TValue, NodeRuntimeError> =>
  withSerializedDatabase(runtime, use).pipe(
    Effect.catch((error) =>
      isDurableLifecycleFailure(error)
        ? engageLocalFence(runtime).pipe(Effect.andThen(Effect.fail(error)))
        : Effect.fail(error),
    ),
  );

const resolveActiveAuthorization = Effect.fn(
  "CodexAuth.resolveActiveAuthorization",
)(function* (
  database: DatabaseSync,
  owner: CodexLaunchOwner,
  request: ProcessResourceLaunchRequest,
): Effect.fn.Return<ShownCodexAuthorization, NodeRuntimeError> {
  const shown = yield* showAuthorization(database);
  if (
    shown?.authorization.state !== "active" ||
    shown.authorization.executablePath !== request.executable ||
    !shown.authorization.ownerKinds.includes(owner.kind)
  ) {
    return yield* Effect.fail(codexDenied());
  }
  return shown.authorization;
});

const issuePermitInput = (input: {
  readonly owner: CodexLaunchOwner;
  readonly policy: CodexPolicy;
  readonly request: ProcessResourceLaunchRequest;
}) => {
  const fenceId = `fence_${randomUUID().replaceAll("-", "")}`;
  return {
    commandId: commandIdFor(
      "issue",
      `${input.owner.commandId}:${input.owner.kind}:${input.request.executable}:${fenceId}`,
    ),
    fenceId,
    ownerKind: input.owner.kind,
    policy: input.policy,
    recordedAt: nowIso(),
    requestDigest: requestDigestFor({
      owner: input.owner,
      phase: "issue",
      policy: input.policy,
      request: {
        arguments_: input.request.arguments_,
        executable: input.request.executable,
        workingDirectory: input.request.workingDirectory,
      },
    }),
    scopeCommandId: input.owner.commandId,
    scopeSessionId:
      input.owner.kind === "codex-session" ? input.owner.sessionId : undefined,
  };
};

const issuePermit = Effect.fn("CodexAuth.issuePermit")(function* (
  database: DatabaseSync,
  input: {
    readonly owner: CodexLaunchOwner;
    readonly policy: CodexPolicy;
    readonly request: ProcessResourceLaunchRequest;
  },
) {
  const requestInput = issuePermitInput(input);
  return yield* Effect.try({
    catch: (error) =>
      storageFailure(error, "Failed to issue integration permit."),
    try: () => issueCodexIntegrationPermit(database, requestInput).permit,
  });
});

const dispatchPermitInput = (input: {
  readonly permitId: string;
  readonly policy: CodexPolicy;
  readonly revision: string;
}) => ({
  commandId: commandIdFor("dispatch", input.permitId),
  permitId: input.permitId,
  policy: input.policy,
  recordedAt: nowIso(),
  requestDigest: requestDigestFor({
    permitId: input.permitId,
    phase: "dispatch",
    policy: input.policy,
    revision: input.revision,
  }),
  revision: input.revision,
});

const dispatchPermit = Effect.fn("CodexAuth.dispatchPermit")(function* (
  database: DatabaseSync,
  input: {
    readonly permitId: string;
    readonly policy: CodexPolicy;
    readonly revision: string;
  },
) {
  const requestInput = dispatchPermitInput(input);
  return yield* Effect.try({
    catch: (error) =>
      storageFailure(error, "Failed to dispatch integration permit."),
    try: () => dispatchCodexIntegrationPermit(database, requestInput).permit,
  });
});

const startPermitInput = (input: {
  readonly permitId: string;
  readonly policy: CodexPolicy;
  readonly processTreeId: string;
  readonly revision: string;
}) => ({
  commandId: commandIdFor("start", `${input.permitId}:${input.processTreeId}`),
  permitId: input.permitId,
  policy: input.policy,
  processTreeId: input.processTreeId,
  recordedAt: nowIso(),
  requestDigest: requestDigestFor({
    permitId: input.permitId,
    phase: "start",
    policy: input.policy,
    processTreeId: input.processTreeId,
    revision: input.revision,
  }),
  revision: input.revision,
});

const startPermit = Effect.fn("CodexAuth.startPermit")(function* (
  database: DatabaseSync,
  input: {
    readonly permitId: string;
    readonly policy: CodexPolicy;
    readonly processTreeId: string;
    readonly revision: string;
  },
) {
  const requestInput = startPermitInput(input);
  const result = yield* Effect.try({
    catch: (error) =>
      storageFailure(error, "Failed to start integration permit."),
    try: () => startCodexIntegrationPermit(database, requestInput),
  });
  if (result.permit.state !== "started") {
    return yield* Effect.fail(codexDenied());
  }
});

const settlePermit = Effect.fn("CodexAuth.settlePermit")(function* (
  database: DatabaseSync,
  input: {
    readonly permitId: string;
    readonly reason:
      "cleanup_unknown" | "completed" | "failed" | "revoked_after_start";
  },
) {
  const recordedAt = nowIso();
  yield* Effect.try({
    catch: (error) =>
      storageFailure(error, "Failed to settle integration permit."),
    try: () =>
      settleCodexIntegrationPermit(database, {
        commandId: commandIdFor("settle", `${input.permitId}:${input.reason}`),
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
    try: () => listCodexUnsettledPermits(database, revision, 8),
  });

const issuedRecoveryReason = (expiresAt: string): "expired" | "failed" =>
  Date.parse(nowIso()) >= Date.parse(expiresAt) ? "expired" : "failed";

const recoverIssuedPermit = (
  database: DatabaseSync,
  revision: string,
  permit: { readonly expiresAt: string; readonly id: string },
) => {
  const reason = issuedRecoveryReason(permit.expiresAt);
  return Effect.try({
    catch: (error) =>
      storageFailure(error, "Failed to settle issued permit during recovery."),
    try: () =>
      settleCodexIntegrationPermit(database, {
        commandId: commandIdFor("recover-issued", `${permit.id}:${reason}`),
        permitId: permit.id,
        reason,
        recordedAt: nowIso(),
        requestDigest: requestDigestFor({
          permitId: permit.id,
          phase: "recover-issued",
          reason,
          revision,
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

const recoverPermit = (
  database: DatabaseSync,
  revision: string,
  permit: {
    readonly expiresAt: string;
    readonly id: string;
    readonly state: string;
  },
) =>
  permit.state === "dispatching" || permit.state === "started"
    ? settlePermit(database, {
        permitId: permit.id,
        reason: "cleanup_unknown",
      })
    : recoverIssuedPermit(database, revision, permit);

const recoverUnsettledPermits = Effect.fn("CodexAuth.recoverUnsettledPermits")(
  function* (database: DatabaseSync): Effect.fn.Return<void, NodeRuntimeError> {
    const shown = yield* showAuthorization(database);
    if (shown === undefined) return;
    const unsettledCount =
      shown.activeUnsettledPermits + shown.revokingUnsettledPermits;
    if (unsettledCount === 0) return;
    const revision = shown.authorization.revision;
    const permits = yield* listRecoveryPermits(database, revision);
    yield* ensureRecoverySetMatches(permits, unsettledCount);
    yield* Effect.all(
      permits.map((permit) => recoverPermit(database, revision, permit)),
      {
        concurrency: 1,
        discard: true,
      },
    );
  },
);

const policyFromAuthorization = (authorization: {
  readonly adapterVersion: string;
  readonly sandboxPolicyRevision: string;
  readonly vouchPolicyRevision: string;
}): CodexPolicy => ({
  adapterVersion: authorization.adapterVersion,
  sandboxPolicyRevision: authorization.sandboxPolicyRevision,
  vouchPolicyRevision: authorization.vouchPolicyRevision,
});

type LaunchPermitContext = {
  readonly authorization: {
    readonly executablePath: string;
    readonly executableSha256: string;
    readonly ownerKinds: readonly ("codex-probe" | "codex-session")[];
    readonly revision: string;
  };
  readonly permit: {
    readonly fenceId: string;
    readonly id: string;
  };
  readonly policy: CodexPolicy;
  readonly runtime: AuthorizationManagerRuntime;
};

const settleLaunchPermit = (
  input: LaunchPermitContext,
  reason: "cleanup_unknown" | "completed" | "failed" | "revoked_after_start",
) =>
  runLifecycleOperation(input.runtime, (database) =>
    settlePermit(database, {
      permitId: input.permit.id,
      reason,
    }),
  );

const startLaunchPermit = (input: LaunchPermitContext, processTreeId: string) =>
  runLifecycleOperation(input.runtime, (database) =>
    startPermit(database, {
      permitId: input.permit.id,
      policy: input.policy,
      processTreeId,
      revision: input.authorization.revision,
    }),
  );

const launchPermitCallbacks = (
  input: LaunchPermitContext,
): Pick<
  CodexLaunchAuthorization,
  "onLaunchFailed" | "onPreparedToStart" | "onTreeSettled"
> => ({
  onLaunchFailed: (reason) => settleLaunchPermit(input, reason),
  onPreparedToStart: (processTreeId) => startLaunchPermit(input, processTreeId),
  onTreeSettled: (reason) => settleLaunchPermit(input, reason),
});

const codexVouchTarget = (
  input: LaunchPermitContext,
): CodexLaunchAuthorization["vouchTarget"] => ({
  adapter: "codex",
  adapterVersion: input.policy.adapterVersion,
  executablePath: input.authorization.executablePath,
  ownerKinds: input.authorization.ownerKinds,
  sandboxPolicyRevision: input.policy.sandboxPolicyRevision,
  sha256: input.authorization.executableSha256,
  vouchPolicyRevision: input.policy.vouchPolicyRevision,
});

const codexLaunchAuthorizationFromPermit = (input: {
  readonly authorization: LaunchPermitContext["authorization"];
  readonly permit: LaunchPermitContext["permit"];
  readonly policy: LaunchPermitContext["policy"];
  readonly runtime: LaunchPermitContext["runtime"];
}): ProcessLaunchAuthorization => {
  const callbacks = launchPermitCallbacks(input);
  const launchAuthorization: CodexLaunchAuthorization = {
    authorizationRevision: input.authorization.revision,
    fenceId: input.permit.fenceId,
    onLaunchFailed: callbacks.onLaunchFailed,
    onPreparedToStart: callbacks.onPreparedToStart,
    onTreeSettled: callbacks.onTreeSettled,
    permitId: input.permit.id,
    policy: input.policy,
    vouchTarget: codexVouchTarget(input),
  };
  return Object.freeze({ codex: Object.freeze(launchAuthorization) });
};

const issueAndDispatchPermit = Effect.fn("CodexAuth.issueAndDispatchPermit")(
  function* (input: {
    readonly authorization: LaunchPermitContext["authorization"];
    readonly database: DatabaseSync;
    readonly owner: CodexLaunchOwner;
    readonly policy: CodexPolicy;
    readonly request: ProcessResourceLaunchRequest;
  }): Effect.fn.Return<LaunchPermitContext["permit"], NodeRuntimeError> {
    const permit = yield* issuePermit(input.database, {
      owner: input.owner,
      policy: input.policy,
      request: input.request,
    });
    const dispatch = yield* dispatchPermit(input.database, {
      permitId: permit.id,
      policy: input.policy,
      revision: input.authorization.revision,
    });
    if (dispatch.state !== "dispatching") {
      return yield* Effect.fail(codexDenied());
    }
    return dispatch;
  },
);

const authorizeCodexLaunchInDatabase = (input: {
  readonly database: DatabaseSync;
  readonly owner: CodexLaunchOwner;
  readonly request: ProcessResourceLaunchRequest;
  readonly runtime: AuthorizationManagerRuntime;
}): Effect.Effect<ProcessLaunchAuthorization, NodeRuntimeError> =>
  Effect.gen(function* () {
    yield* requireLocalFenceOpen(input.runtime);
    const authorization = yield* resolveActiveAuthorization(
      input.database,
      input.owner,
      input.request,
    );
    const policy = policyFromAuthorization(authorization);
    const permit = yield* issueAndDispatchPermit({
      authorization,
      database: input.database,
      owner: input.owner,
      policy,
      request: input.request,
    });
    return codexLaunchAuthorizationFromPermit({
      authorization,
      permit,
      policy,
      runtime: input.runtime,
    });
  });

const authorizeCodexLaunch = Effect.fn("CodexAuth.authorizeLaunch")(function* (
  runtime: AuthorizationManagerRuntime,
  request: ProcessResourceLaunchRequest,
): Effect.fn.Return<ProcessLaunchAuthorization, NodeRuntimeError> {
  const owner = request.owner;
  if (!codexOwner(owner)) return yield* Effect.fail(codexDenied());
  return yield* withSerializedDatabase(runtime, (database) =>
    authorizeCodexLaunchInDatabase({
      database,
      owner,
      request,
      runtime,
    }),
  );
});

const spawnWithCodexAuthorization = (
  manager: ProcessResourceManagerService,
  runtime: AuthorizationManagerRuntime,
  request: ProcessResourceLaunchRequest,
) =>
  Effect.gen(function* () {
    if (!hasAuthorizedSpawn(manager)) {
      return yield* Effect.fail(
        managerError(
          "The native process manager does not accept private authorization.",
        ),
      );
    }
    const authorization = yield* authorizeCodexLaunch(runtime, request);
    return yield* manager[processResourceManagerAuthorizedSpawn](
      request,
      authorization,
    );
  });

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
            authorization.codex === undefined
              ? spawn(request, authorization)
              : Effect.fail(codexDenied()),
        }),
  };
};

const authorizationManagerService = (
  manager: ProcessResourceManagerService,
  runtime: AuthorizationManagerRuntime,
) => {
  const revoke = hasCodexAuthorizationRevocation(manager)
    ? manager[processResourceManagerRevokeCodexAuthorization]
    : undefined;
  return {
    ...piRpcManagerCapabilities(manager),
    activeCount: manager.activeCount,
    health: manager.health,
    ...(revoke === undefined
      ? {}
      : { [processResourceManagerRevokeCodexAuthorization]: revoke }),
    refresh: manager.refresh,
    spawn: (request: ProcessResourceLaunchRequest) =>
      request.owner.kind === "codex-probe" ||
      request.owner.kind === "codex-session"
        ? spawnWithCodexAuthorization(manager, runtime, request)
        : manager.spawn(request),
  };
};

const withCodexIntegrationDatabase = Effect.fn(
  "CodexAuth.withIntegrationDatabase",
)(function* (input: {
  readonly databasePath: string;
  readonly manager: ProcessResourceManagerService;
}) {
  const runtime: AuthorizationManagerRuntime = {
    databasePath: input.databasePath,
    lifecycleFence: yield* Ref.make(false),
    semaphore: yield* Semaphore.make(1),
  };
  yield* withSerializedDatabase(runtime, recoverUnsettledPermits);
  return authorizationManagerService(input.manager, runtime);
});

export const withCodexIntegrationAuthorization = (input: {
  readonly databasePath: string;
  readonly enabled: boolean;
  readonly manager: ProcessResourceManagerService;
}): Effect.Effect<
  ProcessResourceManagerService,
  NodeRuntimeError,
  Scope.Scope
> =>
  input.enabled
    ? withCodexIntegrationDatabase({
        databasePath: input.databasePath,
        manager: input.manager,
      })
    : Effect.succeed(input.manager);
