import { lstat, mkdir, realpath, rm } from "node:fs/promises";
import { dirname, join } from "node:path";

import { Effect } from "effect";

import type {
  PiRpcLaunchAuthorization,
  ProcessResourceLaunchRequest,
  ProcessResourceManagerService,
} from "../../../runtime/process/resource/contract/index.js";
import {
  PiRpcFailure,
  piRpcFailure,
  type PiRpcLaunchPlan,
  type PiRpcProcess,
} from "../contract/index.js";

import { acquirePiRpcConversation } from "./conversation.js";
import { acquireAuthorizedPiRpcProcess } from "./managed-process.js";

export type PiRpcNoModelProbeObservation = {
  readonly autoCompactionEnabled: false;
  readonly autoRetryEnabled: false;
  readonly modelTurnStarted: false;
  readonly runtime: "pi-rpc";
  readonly state: "compatible";
};

export type PiRpcNoModelProbeInput = {
  readonly authorization: PiRpcLaunchAuthorization;
  readonly launchPlan: PiRpcLaunchPlan;
  readonly manager: ProcessResourceManagerService;
};

export const PI_RPC_NO_MODEL_HANDSHAKE_TIMEOUT_MILLISECONDS = 1800;
const PI_RPC_NO_MODEL_HANDSHAKE_TIMEOUT = "1800 millis";

type PreparedProbeDirectories = {
  readonly runtimeRoot: string;
};

const invalidProbe = (message: string): PiRpcFailure =>
  piRpcFailure("invalid_request", message);

const cleanupFailure = (): PiRpcFailure =>
  piRpcFailure(
    "cleanup_unknown",
    "The request-private Pi RPC directory cleanup is unknown.",
  );

const sameStringArray = (
  left: readonly string[],
  right: readonly string[],
): boolean =>
  left.length === right.length &&
  left.every((value, index) => right[index] === value);

const sameEnvironment = (
  left: Readonly<NodeJS.ProcessEnv>,
  right: Readonly<NodeJS.ProcessEnv>,
): boolean => {
  const leftEntries = Object.entries(left).sort(([leftKey], [rightKey]) =>
    leftKey.localeCompare(rightKey, "en"),
  );
  const rightEntries = Object.entries(right).sort(([leftKey], [rightKey]) =>
    leftKey.localeCompare(rightKey, "en"),
  );
  return (
    leftEntries.length === rightEntries.length &&
    leftEntries.every(
      ([key, value], index) =>
        rightEntries[index]?.[0] === key && rightEntries[index]?.[1] === value,
    )
  );
};

const artifactMatches = (
  plan: PiRpcLaunchPlan,
  authorization: PiRpcLaunchAuthorization,
): boolean =>
  plan.artifact.entryPath === authorization.artifact.entryPath &&
  plan.artifact.entrySha256 === authorization.artifact.entrySha256 &&
  plan.artifact.interpreterPath === authorization.artifact.interpreterPath &&
  plan.artifact.interpreterSha256 ===
    authorization.artifact.interpreterSha256 &&
  plan.artifact.interpreterVersion ===
    authorization.artifact.interpreterVersion &&
  plan.artifact.packageClosureSha256 ===
    authorization.artifact.packageClosureSha256 &&
  plan.artifact.packageName === authorization.artifact.packageName &&
  plan.artifact.packageVersion === authorization.artifact.packageVersion;

const activationMatches = (
  plan: PiRpcLaunchPlan,
  authorization: PiRpcLaunchAuthorization,
): boolean => {
  const nativeSession = authorization.nativeSession;
  return (
    nativeSession.id === plan.activation.sessionId &&
    nativeSession.directory === plan.sessionDirectory &&
    nativeSession.activation.kind === plan.activation.kind &&
    (plan.activation.kind === "fresh" ||
      (nativeSession.activation.kind === "resume" &&
        nativeSession.activation.sessionFile === plan.activation.sessionFile))
  );
};

const requestMatchesPlan = (
  request: ProcessResourceLaunchRequest,
  plan: PiRpcLaunchPlan,
): boolean =>
  request.executable === plan.executable &&
  request.workingDirectory === plan.workingDirectory &&
  request.standardInput === "pipe" &&
  request.interactiveTerminal === undefined &&
  request.repositoryAuthority === undefined &&
  sameStringArray(request.arguments_, plan.arguments_) &&
  sameEnvironment(request.environment, plan.environment);

const runtimeRootForPlan = (plan: PiRpcLaunchPlan): string | undefined => {
  const runtimeRoot = dirname(plan.agentDirectory);
  const nodePrivateRoot = dirname(dirname(dirname(runtimeRoot)));
  return plan.agentDirectory === join(runtimeRoot, "agent") &&
    plan.homeDirectory === join(runtimeRoot, "home") &&
    plan.sessionDirectory === join(runtimeRoot, "sessions") &&
    plan.temporaryDirectory === join(runtimeRoot, "tmp") &&
    plan.workingDirectory === runtimeRoot &&
    runtimeRoot ===
      join(nodePrivateRoot, "harness", "pi-rpc", plan.activation.sessionId)
    ? runtimeRoot
    : undefined;
};

const requireProbeBinding = (
  input: PiRpcNoModelProbeInput,
): PreparedProbeDirectories => {
  const { authorization, launchPlan } = input;
  const runtimeRoot = runtimeRootForPlan(launchPlan);
  if (
    runtimeRoot === undefined ||
    !artifactMatches(launchPlan, authorization) ||
    !activationMatches(launchPlan, authorization) ||
    !requestMatchesPlan(authorization.launchRequest, launchPlan) ||
    authorization.launchRequest.owner.kind !== "pi-rpc-probe" ||
    authorization.launchRequest.owner.commandId === undefined ||
    authorization.launchRequest.owner.sessionId !==
      launchPlan.activation.sessionId
  ) {
    throw invalidProbe(
      "The Pi RPC probe plan does not match its exact private launch authority.",
    );
  }
  return { runtimeRoot };
};

const privateDirectoryFailure = (): PiRpcFailure =>
  invalidProbe("The Pi RPC request-private directory is invalid.");

const assertPrivateDirectory = async (path: string): Promise<void> => {
  const metadata = await lstat(path);
  const canonical = await realpath(path);
  const currentUid = process.getuid?.();
  if (
    !metadata.isDirectory() ||
    metadata.isSymbolicLink() ||
    canonical !== path ||
    (metadata.mode & 0o077) !== 0 ||
    (currentUid !== undefined && metadata.uid !== currentUid)
  ) {
    throw privateDirectoryFailure();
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

const prepareDirectories = Effect.fn("PiRpcProbe.prepareDirectories")(
  function* (
    prepared: PreparedProbeDirectories,
    plan: PiRpcLaunchPlan,
  ): Effect.fn.Return<void, PiRpcFailure> {
    const nodePrivateRoot = dirname(dirname(dirname(prepared.runtimeRoot)));
    const paths = [
      nodePrivateRoot,
      join(nodePrivateRoot, "harness"),
      join(nodePrivateRoot, "harness", "pi-rpc"),
      prepared.runtimeRoot,
      plan.agentDirectory,
      plan.homeDirectory,
      plan.sessionDirectory,
      plan.temporaryDirectory,
    ];
    yield* Effect.tryPromise({
      catch: (error) =>
        error instanceof PiRpcFailure ? error : privateDirectoryFailure(),
      try: async () => {
        await assertPrivateDirectory(nodePrivateRoot);
        await paths
          .slice(1)
          .reduce(
            (previous, path) =>
              previous.then(async () => makePrivateDirectory(path)),
            Promise.resolve(),
          );
      },
    });
  },
);

const removeRuntimeRoot = (
  prepared: PreparedProbeDirectories,
): Effect.Effect<void, PiRpcFailure> =>
  Effect.tryPromise({
    catch: cleanupFailure,
    try: async () => {
      await assertPrivateDirectory(prepared.runtimeRoot);
      await rm(prepared.runtimeRoot, { recursive: true });
    },
  });

const acquireProbeConversation = (
  process_: PiRpcProcess,
  launchPlan: PiRpcLaunchPlan,
) =>
  acquirePiRpcConversation(process_, launchPlan).pipe(
    Effect.timeoutOrElse({
      duration: PI_RPC_NO_MODEL_HANDSHAKE_TIMEOUT,
      orElse: () =>
        Effect.fail(
          piRpcFailure(
            "transport_failed",
            "The Pi RPC compatibility handshake deadline expired.",
          ),
        ),
    }),
  );

/**
 * Runs the request-scoped installed-Pi compatibility probe. The conversation
 * core sends the two disable commands and its initial get_state request;
 * no conversation, prompt, or native session authority escapes this effect.
 */
const acquireProbe = Effect.fn("PiRpcProbe.acquire")(function* (
  input: PiRpcNoModelProbeInput,
) {
  const process_ = yield* acquireAuthorizedPiRpcProcess({
    authorization: input.authorization,
    manager: input.manager,
  });
  const conversation = yield* acquireProbeConversation(
    process_,
    input.launchPlan,
  );
  return {
    cleanup: conversation.cleanup,
    observation: {
      autoCompactionEnabled: false,
      autoRetryEnabled: false,
      modelTurnStarted: false,
      runtime: "pi-rpc",
      state: "compatible",
    } as const,
  };
});

export const probeAuthorizedPiRpcNoModel = Effect.fn("PiRpcProbe.noModel")(
  function* (
    input: PiRpcNoModelProbeInput,
  ): Effect.fn.Return<PiRpcNoModelProbeObservation, PiRpcFailure> {
    const prepared = yield* Effect.try({
      catch: (error) =>
        error instanceof PiRpcFailure
          ? error
          : invalidProbe("The Pi RPC probe launch binding is invalid."),
      try: () => requireProbeBinding(input),
    });
    yield* prepareDirectories(prepared, input.launchPlan);
    const acquired = yield* Effect.scoped(acquireProbe(input));
    const cleanup = yield* acquired.cleanup;
    if (cleanup.state === "cleanup_unknown") {
      return yield* Effect.fail(cleanup.failure);
    }
    yield* removeRuntimeRoot(prepared);
    return acquired.observation;
  },
);
