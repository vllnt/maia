import { createHash } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { lstat, mkdir, realpath } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { Effect, type Scope } from "effect";

import type {
  ProviderCredentialLease,
  ProviderCredentialLeaseAuthority,
} from "../../provider/index.js";
import {
  type PiRpcLaunchAuthorization,
  type ProcessResourceManagerService,
  processResourcePolicy,
} from "../../runtime/process/resource/contract/index.js";
import type { PiManagedSessionActivationInput } from "../pi-managed/index.js";

import {
  buildPiRpcLaunchPlan,
  PiRpcFailure,
  piRpcFailure,
  type PiRpcLaunchPlan,
  resolvePiRpcArtifact,
} from "./contract/index.js";
import {
  acquirePiRpcConversation,
  type PiRpcConversation,
} from "./runtime-probe/index.js";
import { acquireAuthorizedPiRpcProcess } from "./runtime-probe/index.js";
import {
  hydratePiRpcProviderAuth,
  releasePiRpcProviderLease,
  releasePiRpcProviderLeaseAfterCleanup,
} from "./session-lease.js";
import type { PiRpcSessionOpener } from "./session-service.js";
import { writePiRpcSettingsFile } from "./settings-file.js";

const digest = (value: string): string =>
  createHash("sha256").update(value).digest("hex").slice(0, 48);

const invalidOpen = (message: string): PiRpcFailure =>
  piRpcFailure("invalid_request", message);

const privateDirectoryFailure = (): PiRpcFailure =>
  invalidOpen("The Pi RPC session directory is invalid.");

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

export const resolveBundledPiRpcArtifact = () => {
  const requireFromAgent = createRequire(
    fileURLToPath(import.meta.resolve("@maiaos/agent")),
  );
  const searchPaths = requireFromAgent.resolve.paths(
    "@earendil-works/pi-coding-agent",
  );
  const packageRoot = searchPaths
    ?.map((path) => join(path, "@earendil-works/pi-coding-agent"))
    .find((path) => existsSync(join(path, "package.json")));
  if (packageRoot === undefined) {
    throw invalidOpen("The bundled Pi RPC artifact could not be resolved.");
  }
  return resolvePiRpcArtifact({
    interpreterPath: process.execPath,
    piExecutablePath: join(
      realpathSync.native(packageRoot),
      "dist",
      "bundle",
      "cli.js",
    ),
  });
};

const resolveBundledArtifact = Effect.fn("PiRpcSession.resolveArtifact")(
  function* () {
    return yield* Effect.try({
      catch: (error) =>
        error instanceof PiRpcFailure
          ? error
          : invalidOpen("The bundled Pi RPC artifact could not be resolved."),
      try: resolveBundledPiRpcArtifact,
    });
  },
);

const preparePlanDirectories = Effect.fn("PiRpcSession.prepareDirectories")(
  function* (plan: PiRpcLaunchPlan, nodePrivateRoot: string) {
    const runtimeRoot = dirname(plan.sessionDirectory);
    const paths = [
      nodePrivateRoot,
      join(nodePrivateRoot, "harness"),
      join(nodePrivateRoot, "harness", "pi-rpc"),
      runtimeRoot,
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

const sessionProcessLimits = {
  limits: {
    maximumCpuTimeMilliseconds: 5 * 60 * 1000,
    maximumMemoryBytes: 512 * 1024 * 1024,
    maximumProcessCount: 8,
    maximumWallTimeMilliseconds: 4 * 60 * 1000,
  },
  streamLimits: {
    maximumDataChunkBytes: 16 * 1024,
    maximumPendingInputBytes: 64 * 1024,
    maximumPendingOutputBytes: processResourcePolicy.maximumPendingOutputBytes,
  },
} as const;

const sessionLaunchOwner = (
  activation: PiManagedSessionActivationInput,
): PiRpcLaunchAuthorization["launchRequest"]["owner"] =>
  activation.request.kind === "resume"
    ? {
        commandId: activation.commandId,
        kind: "pi-rpc-session",
        sessionId: activation.sessionId,
        workspaceId: activation.workspaceId,
      }
    : {
        commandId: activation.commandId,
        kind: "pi-rpc-probe",
        sessionId: activation.sessionId,
      };

const sessionLaunchRequest = (
  plan: PiRpcLaunchPlan,
  activation: PiManagedSessionActivationInput,
): PiRpcLaunchAuthorization["launchRequest"] => ({
  arguments_: plan.arguments_,
  environment: plan.environment,
  executable: plan.executable,
  ...sessionProcessLimits,
  owner: sessionLaunchOwner(activation),
  standardInput: "pipe",
  workingDirectory: plan.workingDirectory,
});

const sessionAuthorizationPolicy = {
  adapterVersion: "pi-rpc-v1",
  conversationPolicyRevision: "pi-conversation-offline-v1",
  vouchPolicyRevision: "pi-vouch-v1",
} as const;

const nativeSessionFor = (
  plan: PiRpcLaunchPlan,
  activation: PiManagedSessionActivationInput,
): PiRpcLaunchAuthorization["nativeSession"] => ({
  activation:
    activation.request.kind === "resume"
      ? {
          kind: "resume",
          sessionFile: activation.request.runtimeThreadId,
        }
      : { kind: "fresh" },
  directory: plan.sessionDirectory,
  id: activation.sessionId,
});

const authorizationFor = (
  plan: PiRpcLaunchPlan,
  activation: PiManagedSessionActivationInput,
): PiRpcLaunchAuthorization => {
  const suffix = digest(`${activation.commandId}:${activation.sessionId}`);
  return {
    artifact: plan.artifact,
    authorizationRevision: `pi_rpc_session_authorization_${suffix}`,
    fenceId: `pi_rpc_session_fence_${suffix}`,
    launchRequest: sessionLaunchRequest(plan, activation),
    nativeSession: nativeSessionFor(plan, activation),
    onLaunchFailed: () => Effect.void,
    onPreparedToStart: () => Effect.void,
    onTreeSettled: () => Effect.void,
    permitId: `pi_rpc_session_permit_${suffix}`,
    policy: sessionAuthorizationPolicy,
  };
};

const launchPlanFor = (
  activation: PiManagedSessionActivationInput,
  artifact: ReturnType<typeof resolvePiRpcArtifact>,
) =>
  buildPiRpcLaunchPlan({
    activation:
      activation.request.kind === "resume"
        ? {
            kind: "resume",
            sessionFile: activation.request.runtimeThreadId,
            sessionId: activation.request.runtimeSessionId,
          }
        : { kind: "fresh", sessionId: activation.sessionId },
    artifact,
    nodePrivateRoot: activation.nodePrivateRoot,
    workingDirectory: activation.workingDirectory,
  });

type OpenConversationInput = {
  readonly activation: PiManagedSessionActivationInput;
  readonly manager: ProcessResourceManagerService;
  readonly providerLeases?: ProviderCredentialLeaseAuthority;
};

type LeaseGuard = {
  conversation?: PiRpcConversation;
  lease?: ProviderCredentialLease;
};

const attachProviderLease = Effect.fn("PiRpcSession.attachLease")(function* (
  input: OpenConversationInput & {
    readonly agentDirectory: string;
    readonly guard: LeaseGuard;
  },
) {
  const leases = input.providerLeases;
  if (leases === undefined) return;
  input.guard.lease = yield* hydratePiRpcProviderAuth({
    activation: input.activation,
    agentDirectory: input.agentDirectory,
    providerLeases: leases,
  });
  yield* Effect.addFinalizer(() => {
    const { conversation, lease } = input.guard;
    if (lease === undefined) return Effect.void;
    if (conversation === undefined) {
      return releasePiRpcProviderLease(leases, lease);
    }
    return releasePiRpcProviderLeaseAfterCleanup(
      leases,
      lease,
      conversation.cleanup,
    );
  });
});

const canonicalizePrivateRoot = (
  nodePrivateRoot: string,
): Effect.Effect<string, PiRpcFailure> =>
  Effect.tryPromise({
    catch: (error) =>
      error instanceof PiRpcFailure ? error : privateDirectoryFailure(),
    try: async () => {
      const canonical = await realpath(nodePrivateRoot);
      await assertPrivateDirectory(canonical);
      return canonical;
    },
  });

const openConversation = Effect.fn("PiRpcSession.openConversation")(function* (
  input: OpenConversationInput,
): Effect.fn.Return<PiRpcConversation, PiRpcFailure, Scope.Scope> {
  const artifact = yield* resolveBundledArtifact();
  const nodePrivateRoot = yield* canonicalizePrivateRoot(
    input.activation.nodePrivateRoot,
  );
  const activation = { ...input.activation, nodePrivateRoot };
  const plan = launchPlanFor(activation, artifact);
  yield* preparePlanDirectories(plan, nodePrivateRoot);
  yield* writePiRpcSettingsFile(plan.agentDirectory);
  const guard: LeaseGuard = {};
  yield* attachProviderLease({
    ...input,
    activation,
    agentDirectory: plan.agentDirectory,
    guard,
  });
  const conversation = yield* acquirePiRpcConversation(
    yield* acquireAuthorizedPiRpcProcess({
      authorization: authorizationFor(plan, activation),
      manager: input.manager,
    }),
    plan,
  );
  guard.conversation = conversation;
  return conversation;
});

export const makeAuthorizedPiRpcSessionOpener =
  (input: {
    readonly manager: ProcessResourceManagerService;
    readonly providerLeases?: ProviderCredentialLeaseAuthority;
  }): PiRpcSessionOpener =>
  (request) =>
    openConversation({
      activation: request.activation,
      manager: input.manager,
      ...(input.providerLeases === undefined
        ? {}
        : { providerLeases: input.providerLeases }),
    });
