import { createHash, randomUUID } from "node:crypto";
import { type BigIntStats, constants } from "node:fs";
import { lstat, mkdir, open, realpath } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";

import { DateTime, Deferred, Effect, Ref, type Scope, Semaphore } from "effect";

import { piRpcIntegrationRuntimePolicy } from "../../integration-authorization/pi-rpc-application.js";
import {
  makeNodeRuntimeError,
  NodeRuntimeError,
} from "../../runtime/errors.js";
import type {
  PiRpcLaunchAuthorization,
  ProcessResourceLaunchRequest,
  ProcessResourceManagerService,
} from "../../runtime/process/resource/contract.js";
import {
  hasPiRpcAuthorizationRevocation,
  processResourceManagerRevokePiRpcAuthorization,
} from "../../runtime/process/resource/internal-spawn.js";
import type { SessionRuntimeAdmission } from "../../session/runtime/admission.js";
import type { NodeDatabaseResource } from "../../storage/node-database.js";
import type { InstalledHarnessScannerService } from "../installed/scan.js";

import { resolvePiRpcArtifact } from "./artifact.js";
import type {
  PiRpcAuthorizationProjection,
  PiRpcPermitTerminalReason,
} from "./authorization/index.js";
import {
  buildPiRpcLaunchPlan,
  PI_RPC_SESSION_PACKAGE_VERSION,
  type PiRpcArtifactIdentity,
  PiRpcFailure,
  piRpcFailure,
  type PiRpcLaunchPlan,
} from "./contract.js";
import {
  acquirePiRpcConversation,
  type PiRpcConversation,
} from "./conversation.js";
import { acquireAuthorizedPiRpcProcess } from "./managed-process.js";
import { authorizationMatchesPiRpcArtifact } from "./runtime-probe.js";
import {
  makePiRpcSessionScheduler,
  piRpcActivationRequest,
  type PiRpcSessionActivationInput,
  type PiRpcSessionOpener,
} from "./session-service.js";

const piRpcSessionProcessPolicy = Object.freeze({
  limits: {
    maximumCpuTimeMilliseconds: 30 * 60 * 1000,
    maximumMemoryBytes: 512 * 1024 * 1024,
    maximumProcessCount: 8,
    maximumWallTimeMilliseconds: 60 * 60 * 1000,
  },
  streamLimits: {
    maximumDataChunkBytes: 16 * 1024,
    maximumPendingInputBytes: 64 * 1024,
    maximumPendingOutputBytes: 256 * 1024,
  },
} as const);

export const PI_RPC_MAX_SESSION_FILE_BYTES = 16 * 1024 * 1024;

type PersistentSessionFileIdentity = {
  readonly device: bigint;
  readonly inode: bigint;
  readonly path: string;
};

type PiRpcSessionLaunchApplication = {
  readonly database: NodeDatabaseResource;
  readonly installedHarnesses: InstalledHarnessScannerService;
  readonly manager: ProcessResourceManagerService;
};

type PermitLifecycle = {
  readonly application: PiRpcSessionLaunchApplication;
  readonly attemptId: string;
  readonly authorization: PiRpcAuthorizationProjection;
  readonly permitId: string;
  readonly selectedPiExecutablePath: string;
  readonly settled: Ref.Ref<boolean>;
  readonly settlementLock: Semaphore.Semaphore;
};

type PlannedPiRpcSession = {
  readonly authorization: PiRpcAuthorizationProjection;
  readonly executable: string;
  readonly freshTimestamp?: string;
  readonly plan: PiRpcLaunchPlan;
};

type PreparedPiRpcLaunch = {
  readonly persistentIdentity: PersistentSessionFileIdentity;
  readonly plan: PiRpcLaunchPlan;
  readonly request: ReturnType<typeof launchRequest>;
};

type OpenedAuthorizedSession = {
  readonly authorizeTurn: Effect.Effect<void, NodeRuntimeError | PiRpcFailure>;
  readonly conversation: Effect.Success<
    ReturnType<typeof acquirePiRpcConversation>
  >;
  readonly executableVersion: string;
};

type PreparedPiRpcSession = {
  readonly launch: PreparedPiRpcLaunch;
  readonly lifecycle: PermitLifecycle;
};

const digest = (value: unknown): string =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

const commandId = (
  lifecycle: PermitLifecycle,
  phase: "dispatch" | "issue" | "settle" | "start",
): string => `pi.session.${phase}.${lifecycle.attemptId}`;

const requestDigest = (phase: string, value: unknown): string =>
  digest({ phase, value });

const permitIdentity = (authorization: PiRpcAuthorizationProjection) => ({
  authorizationRevision: authorization.revision,
  closureSha256: authorization.artifact.closureSha256,
  entrySha256: authorization.artifact.entrySha256,
  interpreterSha256: authorization.artifact.interpreterSha256,
  policy: {
    adapterVersion: authorization.adapterVersion,
    conversationPolicyRevision: authorization.conversationPolicyRevision,
    vouchPolicyRevision: authorization.vouchPolicyRevision,
  },
});

const launchArtifact = (
  authorization: PiRpcAuthorizationProjection,
): PiRpcArtifactIdentity => ({
  entryPath: authorization.artifact.entryPath,
  entrySha256: authorization.artifact.entrySha256,
  interpreterPath: authorization.artifact.interpreterPath,
  interpreterSha256: authorization.artifact.interpreterSha256,
  interpreterVersion: authorization.artifact.interpreterVersion,
  packageClosureSha256: authorization.artifact.closureSha256,
  packageName: authorization.artifact.packageName,
  packageVersion: authorization.artifact.packageVersion,
});

const activeAuthorization = Effect.fn("PiRpcSession.activeAuthorization")(
  function* (database: NodeDatabaseResource) {
    const shown = yield* database.showPiRpcIntegrationAuthorization();
    if (
      shown?.authorization.state !== "active" ||
      !shown.authorization.ownerKinds.includes("pi-rpc-session") ||
      shown.authorization.adapterVersion !==
        piRpcIntegrationRuntimePolicy.adapterVersion ||
      shown.authorization.conversationPolicyRevision !==
        piRpcIntegrationRuntimePolicy.conversationPolicyRevision ||
      shown.authorization.vouchPolicyRevision !==
        piRpcIntegrationRuntimePolicy.vouchPolicyRevision ||
      shown.authorization.artifact.packageVersion !==
        PI_RPC_SESSION_PACKAGE_VERSION
    ) {
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "command_not_implemented",
          "Pi RPC sessions require a fresh current integration plan and apply.",
        ),
      );
    }
    return shown.authorization;
  },
);

const authorizeTurnFor = (
  database: NodeDatabaseResource,
  expected: PiRpcAuthorizationProjection,
): Effect.Effect<void, NodeRuntimeError | PiRpcFailure> =>
  activeAuthorization(database).pipe(
    Effect.flatMap((current) =>
      isDeepStrictEqual(current, expected)
        ? Effect.void
        : Effect.fail(
            piRpcFailure(
              "command_rejected",
              "The Pi RPC session authorization changed after activation.",
            ),
          ),
    ),
    Effect.catchIf(
      (error) =>
        error instanceof NodeRuntimeError &&
        error.code === "command_not_implemented",
      () =>
        Effect.fail(
          piRpcFailure(
            "command_rejected",
            "The exact Pi RPC session authorization is no longer active.",
          ),
        ),
    ),
  );

const selectedPiExecutable = Effect.fn("PiRpcSession.selectExecutable")(
  function* (installedHarnesses: InstalledHarnessScannerService) {
    const resolve = installedHarnesses.resolvePiForAuthorization;
    if (resolve === undefined) {
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "resource_not_found",
          "The installed Pi RPC executable was not found.",
        ),
      );
    }
    const selected = yield* resolve();
    if (selected.state !== "resolved") {
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "path_invalid",
          "The installed Pi RPC executable is not safely selectable.",
        ),
      );
    }
    return selected.executable.path;
  },
);

const resolveAuthorizedArtifact = Effect.fn(
  "PiRpcSession.resolveAuthorizedArtifact",
)(function* (
  authorization: PiRpcAuthorizationProjection,
  selectedPiExecutablePath: string,
) {
  const artifact = yield* Effect.try({
    catch: () =>
      makeNodeRuntimeError(
        "path_invalid",
        "The installed Pi RPC artifact identity is invalid.",
      ),
    try: () =>
      resolvePiRpcArtifact({
        interpreterPath: authorization.artifact.interpreterPath,
        piExecutablePath: selectedPiExecutablePath,
      }),
  });
  if (!authorizationMatchesPiRpcArtifact(authorization, artifact)) {
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "path_invalid",
        "The installed Pi RPC artifact no longer matches its authorization.",
      ),
    );
  }
  return artifact;
});

const invalidPrivateDirectory = () =>
  piRpcFailure(
    "invalid_request",
    "The persistent Pi RPC node-private directory is invalid.",
  );

const assertPrivateDirectory = async (path: string): Promise<void> => {
  const metadata = await lstat(path);
  if (
    !metadata.isDirectory() ||
    metadata.isSymbolicLink() ||
    (await realpath(path)) !== path ||
    (metadata.mode & 0o077) !== 0 ||
    (process.getuid?.() !== undefined && metadata.uid !== process.getuid?.())
  ) {
    throw invalidPrivateDirectory();
  }
};

const makePrivateDirectory = async (path: string): Promise<void> => {
  try {
    await mkdir(path, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  await assertPrivateDirectory(path);
};

const preparePersistentDirectories = Effect.fn(
  "PiRpcSession.preparePersistentDirectories",
)(function* (nodePrivateRoot: string, plan: PiRpcLaunchPlan) {
  const privateDirectory = (path: string) =>
    Effect.tryPromise({
      catch: (error) =>
        error instanceof PiRpcFailure ? error : invalidPrivateDirectory(),
      try: () => makePrivateDirectory(path),
    });
  yield* Effect.tryPromise({
    catch: (error) =>
      error instanceof PiRpcFailure ? error : invalidPrivateDirectory(),
    try: () => assertPrivateDirectory(nodePrivateRoot),
  });
  yield* Effect.forEach(
    [
      join(nodePrivateRoot, "harness"),
      join(nodePrivateRoot, "harness", "pi-rpc"),
      join(nodePrivateRoot, "harness", "pi-rpc", plan.activation.sessionId),
      plan.agentDirectory,
      plan.homeDirectory,
      plan.sessionDirectory,
      plan.temporaryDirectory,
    ],
    privateDirectory,
    { discard: true },
  );
});

const sessionFileFailure = () =>
  piRpcFailure(
    "protocol_invalid",
    "Pi RPC did not preserve its exact node-private session file.",
  );

const sessionFileLimitFailure = () =>
  piRpcFailure(
    "output_limit_exceeded",
    "The persisted Pi RPC session file exceeds its byte limit.",
  );

const requireCanonicalTimestamp = (value: unknown): string => {
  if (typeof value !== "string") throw sessionFileFailure();
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed) || new Date(parsed).toISOString() !== value) {
    throw sessionFileFailure();
  }
  return value;
};

const parseSessionRecord = (text: string): Record<string, unknown> => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw sessionFileFailure();
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw sessionFileFailure();
  }
  return parsed as Record<string, unknown>;
};

const requireSessionEntry = (line: string): void => {
  if (line.length === 0 || parseSessionRecord(line).type === "session") {
    throw sessionFileFailure();
  }
};

const requireExactSessionHeader = (
  record: Record<string, unknown>,
  sessionFile: string,
  plan: PiRpcLaunchPlan,
): void => {
  const timestamp = requireCanonicalTimestamp(record.timestamp);
  const expectedName = `${timestamp.replaceAll(/[:.]/gu, "-")}_${plan.activation.sessionId}.jsonl`;
  if (
    !isDeepStrictEqual(Object.keys(record).toSorted(), [
      "cwd",
      "id",
      "timestamp",
      "type",
      "version",
    ]) ||
    record.type !== "session" ||
    record.version !== 3 ||
    record.id !== plan.activation.sessionId ||
    record.cwd !== plan.workingDirectory ||
    basename(sessionFile) !== expectedName
  ) {
    throw sessionFileFailure();
  }
};

const requireSessionHeader = (
  text: string,
  sessionFile: string,
  plan: PiRpcLaunchPlan,
): void => {
  const lines = text.split("\n");
  if (lines.at(-1) !== "") throw sessionFileFailure();
  lines.pop();
  const headerText = lines.shift();
  if (headerText === undefined || Buffer.byteLength(headerText) > 4096) {
    throw sessionFileFailure();
  }
  requireExactSessionHeader(parseSessionRecord(headerText), sessionFile, plan);
  lines.forEach(requireSessionEntry);
};

type SessionFileMetadata = {
  readonly canonicalPath: string;
  readonly currentUid?: number;
  readonly expected?: PersistentSessionFileIdentity;
  readonly metadata: BigIntStats;
  readonly sessionFile: string;
};

const requirePreCanonicalSessionFileMetadata = (
  metadata: BigIntStats,
  pathMetadata: BigIntStats,
): void => {
  if (metadata.size > BigInt(PI_RPC_MAX_SESSION_FILE_BYTES)) {
    throw sessionFileLimitFailure();
  }
  if (
    !metadata.isFile() ||
    pathMetadata.isSymbolicLink() ||
    pathMetadata.dev !== metadata.dev ||
    pathMetadata.ino !== metadata.ino ||
    metadata.nlink !== 1n ||
    metadata.size === 0n ||
    Number(metadata.mode & 0o777n) !== 0o600
  ) {
    throw sessionFileFailure();
  }
};

const requireSessionFileMetadata = (input: SessionFileMetadata): void => {
  const { canonicalPath, currentUid, expected, metadata, sessionFile } = input;
  if (
    canonicalPath !== sessionFile ||
    (currentUid !== undefined && metadata.uid !== BigInt(currentUid)) ||
    (expected !== undefined &&
      (expected.path !== sessionFile ||
        expected.device !== metadata.dev ||
        expected.inode !== metadata.ino))
  ) {
    throw sessionFileFailure();
  }
};

const inspectSessionFile = async (
  sessionFile: string,
  plan: PiRpcLaunchPlan,
  expected?: PersistentSessionFileIdentity,
): Promise<PersistentSessionFileIdentity> => {
  if (dirname(sessionFile) !== plan.sessionDirectory) {
    throw sessionFileFailure();
  }
  const handle = await open(
    sessionFile,
    constants.O_RDONLY | constants.O_NOFOLLOW,
  );
  try {
    const metadata = await handle.stat({ bigint: true });
    const pathMetadata = await lstat(sessionFile, { bigint: true });
    const currentUid = process.getuid?.();
    requirePreCanonicalSessionFileMetadata(metadata, pathMetadata);
    requireSessionFileMetadata({
      canonicalPath: await realpath(sessionFile),
      ...(currentUid === undefined ? {} : { currentUid }),
      ...(expected === undefined ? {} : { expected }),
      metadata,
      sessionFile,
    });
    requireSessionHeader(await handle.readFile("utf8"), sessionFile, plan);
    return { device: metadata.dev, inode: metadata.ino, path: sessionFile };
  } finally {
    await handle.close();
  }
};

const validateSessionFilePath = Effect.fn(
  "PiRpcSession.validateSessionFilePath",
)(function* (
  sessionFile: string,
  plan: PiRpcLaunchPlan,
  expected?: PersistentSessionFileIdentity,
): Effect.fn.Return<PersistentSessionFileIdentity, PiRpcFailure> {
  return yield* Effect.tryPromise({
    catch: (error) =>
      error instanceof PiRpcFailure ? error : sessionFileFailure(),
    try: () => inspectSessionFile(sessionFile, plan, expected),
  });
});

const writeFreshSessionFile = (
  sessionFile: string,
  header: string,
): Effect.Effect<void, PiRpcFailure> =>
  Effect.tryPromise({
    catch: (error) =>
      error instanceof PiRpcFailure ? error : sessionFileFailure(),
    try: async () => {
      const handle = await open(
        sessionFile,
        constants.O_CREAT |
          constants.O_EXCL |
          constants.O_WRONLY |
          constants.O_NOFOLLOW,
        0o600,
      );
      try {
        await handle.writeFile(header, "utf8");
        await handle.sync();
      } finally {
        await handle.close();
      }
    },
  });

const materializeFreshSessionFile = Effect.fn(
  "PiRpcSession.materializeFreshFile",
)(function* (plan: PiRpcLaunchPlan, timestamp: string) {
  if (
    plan.activation.kind !== "fresh" ||
    plan.activation.sessionFile === undefined
  ) {
    return yield* Effect.fail(sessionFileFailure());
  }
  const sessionFile = plan.activation.sessionFile;
  const header = `${JSON.stringify({
    cwd: plan.workingDirectory,
    id: plan.activation.sessionId,
    timestamp,
    type: "session",
    version: 3,
  })}\n`;
  yield* writeFreshSessionFile(sessionFile, header);
  return yield* validateSessionFilePath(sessionFile, plan);
});

const validatePersistentSessionFile = (
  conversation: PiRpcConversation,
  plan: PiRpcLaunchPlan,
  expected: PersistentSessionFileIdentity,
) =>
  validateSessionFilePath(conversation.activation.sessionFile, plan, expected);

const guardConversationPrompt = (
  conversation: PiRpcConversation,
  validate: Effect.Effect<void, PiRpcFailure>,
): PiRpcConversation["prompt"] =>
  Effect.fn("PiRpcSession.guardPrompt")(function* (input) {
    yield* validate;
    const prompt = yield* conversation.prompt(input);
    return {
      ...prompt,
      settled: prompt.settled.pipe(Effect.tap(() => validate)),
    };
  });

const bindPersistentSessionGuard = Effect.fn(
  "PiRpcSession.bindPersistentGuard",
)(function* (
  conversation: PiRpcConversation,
  plan: PiRpcLaunchPlan,
  expected: PersistentSessionFileIdentity,
): Effect.fn.Return<PiRpcConversation> {
  const fileFailure = yield* Deferred.make<never, PiRpcFailure>();
  const validate = validatePersistentSessionFile(
    conversation,
    plan,
    expected,
  ).pipe(
    Effect.tapError((failure) =>
      Deferred.fail(fileFailure, failure).pipe(Effect.asVoid),
    ),
    Effect.asVoid,
  );
  return {
    ...conversation,
    failure: Effect.raceFirst(
      conversation.failure,
      Deferred.await(fileFailure),
    ),
    getState: validate.pipe(Effect.andThen(conversation.getState)),
    prompt: guardConversationPrompt(conversation, validate),
  };
});

const settlePermitOnce = Effect.fn("PiRpcSession.settlePermit")(function* (
  lifecycle: PermitLifecycle,
  reason: PiRpcPermitTerminalReason,
) {
  yield* Effect.uninterruptible(
    lifecycle.settlementLock.withPermit(
      Effect.gen(function* () {
        if (yield* Ref.get(lifecycle.settled)) return;
        yield* lifecycle.application.database.settlePiRpcIntegrationPermit({
          commandId: commandId(lifecycle, "settle"),
          permitId: lifecycle.permitId,
          reason,
          requestDigest: requestDigest("settle", {
            permitId: lifecycle.permitId,
            reason,
          }),
        });
        yield* Ref.set(lifecycle.settled, true);
      }),
    ),
  );
});

const settleTreeAndDrainAuthorization = Effect.fn(
  "PiRpcSession.settleTreeAndDrainAuthorization",
)(function* (
  lifecycle: PermitLifecycle,
  reason: "cleanup_unknown" | "completed" | "failed" | "revoked_after_start",
) {
  yield* settlePermitOnce(lifecycle, reason);
  if (
    reason === "cleanup_unknown" &&
    hasPiRpcAuthorizationRevocation(lifecycle.application.manager)
  ) {
    yield* lifecycle.application.manager[
      processResourceManagerRevokePiRpcAuthorization
    ](lifecycle.authorization.revision);
  }
});

const validateBeforePermitStart = (
  lifecycle: PermitLifecycle,
  launch: PreparedPiRpcLaunch,
): Effect.Effect<void, NodeRuntimeError> =>
  resolveAuthorizedArtifact(
    lifecycle.authorization,
    lifecycle.selectedPiExecutablePath,
  ).pipe(
    Effect.andThen(
      validateSessionFilePath(
        launch.persistentIdentity.path,
        launch.plan,
        launch.persistentIdentity,
      ).pipe(
        Effect.mapError(() =>
          makeNodeRuntimeError(
            "path_invalid",
            "The bound Pi RPC session file changed before START.",
          ),
        ),
      ),
    ),
    Effect.asVoid,
  );

const startPermit = Effect.fn("PiRpcSession.startPermit")(function* (
  lifecycle: PermitLifecycle,
  processTreeId: string,
  launch: PreparedPiRpcLaunch,
) {
  yield* validateBeforePermitStart(lifecycle, launch);
  yield* lifecycle.application.database.startPiRpcIntegrationPermit({
    commandId: commandId(lifecycle, "start"),
    ...permitIdentity(lifecycle.authorization),
    permitId: lifecycle.permitId,
    processTreeId,
    requestDigest: requestDigest("start", {
      permitId: lifecycle.permitId,
      processTreeId,
    }),
  });
});

const issuePermit = Effect.fn("PiRpcSession.issuePermit")(function* (
  lifecycle: PermitLifecycle,
  activation: PiRpcSessionActivationInput,
  runtimeSessionId: string,
) {
  const identity = permitIdentity(lifecycle.authorization);
  const issued =
    yield* lifecycle.application.database.issuePiRpcIntegrationPermit({
      ...identity,
      commandId: commandId(lifecycle, "issue"),
      fenceId: `fence.${lifecycle.attemptId}`,
      ownerKind: "pi-rpc-session",
      permitId: lifecycle.permitId,
      requestDigest: requestDigest("issue", {
        activationCommandId: activation.commandId,
        identity,
        runtimeSessionId,
      }),
      runtimeSessionId,
      scopeCommandId: activation.commandId,
    });
  if (issued.delivery !== "new") {
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "storage_conflict",
        "A Pi RPC session permit cannot replay a process launch.",
      ),
    );
  }
});

const dispatchPermit = Effect.fn("PiRpcSession.dispatchPermit")(function* (
  lifecycle: PermitLifecycle,
) {
  const dispatched =
    yield* lifecycle.application.database.dispatchPiRpcIntegrationPermit({
      commandId: commandId(lifecycle, "dispatch"),
      permitId: lifecycle.permitId,
      requestDigest: requestDigest("dispatch", {
        permitId: lifecycle.permitId,
      }),
    });
  if (dispatched.delivery !== "new") {
    yield* settlePermitOnce(lifecycle, "failed");
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "storage_conflict",
        "A Pi RPC session dispatch cannot replay a process launch.",
      ),
    );
  }
});

const launchRequest = (
  activation: PiRpcSessionActivationInput,
  plan: PiRpcLaunchPlan,
): ProcessResourceLaunchRequest & {
  readonly owner: ProcessResourceLaunchRequest["owner"] & {
    readonly commandId: string;
    readonly kind: "pi-rpc-session";
    readonly sessionId: string;
  };
} => ({
  arguments_: plan.arguments_,
  environment: plan.environment,
  executable: plan.executable,
  limits: piRpcSessionProcessPolicy.limits,
  owner: {
    commandId: activation.commandId,
    kind: "pi-rpc-session",
    sessionId: activation.sessionId,
    workspaceId: activation.workspaceId,
  },
  standardInput: "pipe",
  streamLimits: piRpcSessionProcessPolicy.streamLimits,
  workingDirectory: plan.workingDirectory,
});

const nativeSessionLaunch = (
  plan: PiRpcLaunchPlan,
): PiRpcLaunchAuthorization["nativeSession"] => ({
  activation:
    plan.activation.kind === "fresh"
      ? {
          kind: "fresh",
          ...(plan.activation.sessionFile === undefined
            ? {}
            : { sessionFile: plan.activation.sessionFile }),
        }
      : { kind: "resume", sessionFile: plan.activation.sessionFile },
  directory: plan.sessionDirectory,
  id: plan.activation.sessionId,
});

const launchAuthorization = (
  lifecycle: PermitLifecycle,
  launch: PreparedPiRpcLaunch,
): PiRpcLaunchAuthorization => ({
  artifact: launch.plan.artifact,
  authorizationRevision: lifecycle.authorization.revision,
  fenceId: `fence.${lifecycle.attemptId}`,
  launchRequest: launch.request,
  nativeSession: nativeSessionLaunch(launch.plan),
  onLaunchFailed: (reason) =>
    settlePermitOnce(
      lifecycle,
      reason === "cleanup_unknown" ? "cleanup_unknown" : "failed",
    ),
  onPreparedToStart: (processTreeId) =>
    startPermit(lifecycle, processTreeId, launch),
  onTreeSettled: (reason) => settleTreeAndDrainAuthorization(lifecycle, reason),
  permitId: lifecycle.permitId,
  policy: permitIdentity(lifecycle.authorization).policy,
});

const requireSupportedSessionPlatform = (): Effect.Effect<
  void,
  NodeRuntimeError
> =>
  process.platform === "darwin"
    ? Effect.void
    : Effect.fail(
        makeNodeRuntimeError(
          "command_not_implemented",
          "Pi RPC sessions are currently source-enabled only on macOS.",
        ),
      );

const planSessionCoordinates = Effect.fn("PiRpcSession.planCoordinates")(
  function* (activation: PiRpcSessionActivationInput) {
    const nativeSessionId =
      activation.request.kind === "start"
        ? randomUUID()
        : activation.request.runtimeSessionId;
    const runtimeRoot = join(
      activation.nodePrivateRoot,
      "harness",
      "pi-rpc",
      nativeSessionId,
    );
    const freshTimestamp =
      activation.request.kind === "start"
        ? DateTime.formatIso(yield* DateTime.now)
        : undefined;
    return {
      ...(freshTimestamp === undefined ? {} : { freshTimestamp }),
      nativeSessionId,
      runtimeRoot,
    };
  },
);

const launchActivationFor = (
  activation: PiRpcSessionActivationInput,
  coordinates: Effect.Success<ReturnType<typeof planSessionCoordinates>>,
) =>
  coordinates.freshTimestamp === undefined
    ? piRpcActivationRequest(activation, coordinates.nativeSessionId)
    : {
        kind: "fresh" as const,
        sessionFile: join(
          coordinates.runtimeRoot,
          "sessions",
          `${coordinates.freshTimestamp.replaceAll(/[:.]/gu, "-")}_${coordinates.nativeSessionId}.jsonl`,
        ),
        sessionId: coordinates.nativeSessionId,
      };

const planAuthorizedSession = Effect.fn("PiRpcSession.planAuthorized")(
  function* (
    application: PiRpcSessionLaunchApplication,
    activation: PiRpcSessionActivationInput,
  ): Effect.fn.Return<PlannedPiRpcSession, NodeRuntimeError> {
    const authorization = yield* activeAuthorization(application.database);
    const executable = yield* selectedPiExecutable(
      application.installedHarnesses,
    );
    yield* resolveAuthorizedArtifact(authorization, executable);
    const coordinates = yield* planSessionCoordinates(activation);
    return {
      authorization,
      executable,
      ...(coordinates.freshTimestamp === undefined
        ? {}
        : { freshTimestamp: coordinates.freshTimestamp }),
      plan: buildPiRpcLaunchPlan({
        activation: launchActivationFor(activation, coordinates),
        artifact: launchArtifact(authorization),
        nodePrivateRoot: activation.nodePrivateRoot,
        workingDirectory: coordinates.runtimeRoot,
      }),
    };
  },
);

const makePermitLifecycle = Effect.fn("PiRpcSession.makePermitLifecycle")(
  function* (
    application: PiRpcSessionLaunchApplication,
    authorization: PiRpcAuthorizationProjection,
    executable: string,
  ): Effect.fn.Return<PermitLifecycle> {
    const attemptId = randomUUID().replaceAll("-", "");
    return {
      application,
      attemptId,
      authorization,
      permitId: `permit.${attemptId}`,
      selectedPiExecutablePath: executable,
      settled: yield* Ref.make(false),
      settlementLock: yield* Semaphore.make(1),
    };
  },
);

const persistentIdentityFor = Effect.fn("PiRpcSession.persistentIdentityFor")(
  function* (
    lifecycle: PermitLifecycle,
    planned: PlannedPiRpcSession,
    resumedIdentity: PersistentSessionFileIdentity | undefined,
  ): Effect.fn.Return<PersistentSessionFileIdentity, PiRpcFailure> {
    const persistentIdentity =
      planned.plan.activation.kind === "fresh" &&
      planned.freshTimestamp !== undefined
        ? yield* materializeFreshSessionFile(
            planned.plan,
            planned.freshTimestamp,
          ).pipe(
            Effect.onError(() =>
              settlePermitOnce(lifecycle, "failed").pipe(Effect.ignore),
            ),
          )
        : resumedIdentity;
    if (persistentIdentity !== undefined) return persistentIdentity;
    yield* settlePermitOnce(lifecycle, "failed").pipe(Effect.ignore);
    return yield* Effect.fail(sessionFileFailure());
  },
);

const resumedIdentityFor = Effect.fn("PiRpcSession.resumedIdentityFor")(
  function* (
    planned: PlannedPiRpcSession,
  ): Effect.fn.Return<PersistentSessionFileIdentity | undefined, PiRpcFailure> {
    if (planned.plan.activation.kind !== "resume") return;
    return yield* validateSessionFilePath(
      planned.plan.activation.sessionFile,
      planned.plan,
    );
  },
);

type PreparedPiRpcSessionInput = {
  readonly activation: PiRpcSessionActivationInput;
  readonly lifecycle: PermitLifecycle;
  readonly persistentIdentity: PersistentSessionFileIdentity;
  readonly planned: PlannedPiRpcSession;
};

const preparedPiRpcSession = (
  input: PreparedPiRpcSessionInput,
): PreparedPiRpcSession => ({
  launch: {
    persistentIdentity: input.persistentIdentity,
    plan: input.planned.plan,
    request: launchRequest(input.activation, input.planned.plan),
  },
  lifecycle: input.lifecycle,
});

const prepareSessionLaunch = Effect.fn("PiRpcSession.prepareLaunch")(function* (
  application: PiRpcSessionLaunchApplication,
  activation: PiRpcSessionActivationInput,
  planned: PlannedPiRpcSession,
): Effect.fn.Return<PreparedPiRpcSession, NodeRuntimeError | PiRpcFailure> {
  yield* preparePersistentDirectories(activation.nodePrivateRoot, planned.plan);
  const resumedIdentity = yield* resumedIdentityFor(planned);
  const lifecycle = yield* makePermitLifecycle(
    application,
    planned.authorization,
    planned.executable,
  );
  yield* issuePermit(lifecycle, activation, planned.plan.activation.sessionId);
  const persistentIdentity = yield* persistentIdentityFor(
    lifecycle,
    planned,
    resumedIdentity,
  );
  yield* dispatchPermit(lifecycle);
  return preparedPiRpcSession({
    activation,
    lifecycle,
    persistentIdentity,
    planned,
  });
});

const connectPiRpcSession = (
  application: PiRpcSessionLaunchApplication,
  prepared: PreparedPiRpcSession,
): Effect.Effect<
  PiRpcConversation,
  NodeRuntimeError | PiRpcFailure,
  Scope.Scope
> =>
  acquireAuthorizedPiRpcProcess({
    authorization: launchAuthorization(prepared.lifecycle, prepared.launch),
    manager: application.manager,
  }).pipe(
    Effect.flatMap((process_) =>
      acquirePiRpcConversation(process_, prepared.launch.plan),
    ),
    Effect.timeoutOrElse({
      duration: "10 seconds",
      orElse: () =>
        Effect.fail(
          piRpcFailure(
            "transport_failed",
            "The Pi RPC session handshake deadline expired.",
          ),
        ),
    }),
  );

const acquireGuardedConversation = Effect.fn(
  "PiRpcSession.acquireGuardedConversation",
)(function* (
  application: PiRpcSessionLaunchApplication,
  prepared: PreparedPiRpcSession,
): Effect.fn.Return<
  PiRpcConversation,
  NodeRuntimeError | PiRpcFailure,
  Scope.Scope
> {
  const conversation = yield* connectPiRpcSession(application, prepared);
  yield* validatePersistentSessionFile(
    conversation,
    prepared.launch.plan,
    prepared.launch.persistentIdentity,
  );
  return yield* bindPersistentSessionGuard(
    conversation,
    prepared.launch.plan,
    prepared.launch.persistentIdentity,
  );
});

const openAuthorizedSession = Effect.fn("PiRpcSession.openAuthorized")(
  function* (
    application: PiRpcSessionLaunchApplication,
    activation: PiRpcSessionActivationInput,
  ): Effect.fn.Return<
    OpenedAuthorizedSession,
    NodeRuntimeError | PiRpcFailure,
    Scope.Scope
  > {
    yield* requireSupportedSessionPlatform();
    const planned = yield* planAuthorizedSession(application, activation);
    const prepared = yield* prepareSessionLaunch(
      application,
      activation,
      planned,
    );
    const conversation = yield* acquireGuardedConversation(
      application,
      prepared,
    );
    return {
      authorizeTurn: authorizeTurnFor(
        application.database,
        planned.authorization,
      ),
      conversation,
      executableVersion: planned.authorization.artifact.packageVersion,
    };
  },
);

export const piRpcSessionLaunchInternals = {
  bindPersistentSessionGuard,
  materializeFreshSessionFile,
  openAuthorizedSession,
  validateSessionFilePath,
} as const;

export type PiRpcRuntimeService = {
  readonly activateSession: (
    input: PiRpcSessionActivationInput,
  ) => Effect.Effect<void, NodeRuntimeError>;
  readonly interruptRunningTurn: (input: {
    readonly runtimeTurnId: string;
    readonly sessionId: string;
  }) => Effect.Effect<{ readonly acknowledged: true }, NodeRuntimeError>;
  readonly wakeSession: (
    sessionId: string,
  ) => Effect.Effect<void, NodeRuntimeError>;
};

export const makePiRpcRuntimeService = Effect.fn(
  "PiRpcSession.makeRuntimeService",
)(function* (
  application: PiRpcSessionLaunchApplication,
  options: { readonly admission?: SessionRuntimeAdmission } = {},
): Effect.fn.Return<PiRpcRuntimeService, never, Scope.Scope> {
  const open: PiRpcSessionOpener = (input) =>
    openAuthorizedSession(application, input);
  const scheduler = yield* makePiRpcSessionScheduler({
    open,
    ...(options.admission === undefined
      ? {}
      : { admission: options.admission }),
  });
  return {
    activateSession: scheduler.schedule,
    interruptRunningTurn: scheduler.interruptRunningTurn,
    wakeSession: scheduler.wake,
  };
});
