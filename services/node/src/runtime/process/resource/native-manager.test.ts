import { fileURLToPath } from "node:url";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { localNodeStatusResultSchema } from "@maiaos/protocol";
import {
  Deferred,
  Effect,
  Fiber,
  Layer,
  Ref,
  type Scope,
  Stream,
} from "effect";
import { describe, expect, it } from "vitest";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../errors/index.js";

import {
  type CodexLaunchAuthorization,
  type ManagedProcess,
  type ManagedProcessExit,
  type PiRpcLaunchAuthorization,
  type ProcessCleanupOutcome,
  type ProcessLaunchAuthorization,
  type ProcessResourceLaunchRequest,
  type ProcessResourceManagerAuthorizedSpawn,
  processResourceManagerAuthorizedSpawn,
  type ProcessResourceManagerHealth,
  processResourceManagerRevokeIntegrationAuthorization,
  processResourceManagerRevokePiRpcAuthorization,
  type ProcessResourceManagerService,
  type ProcessResourceManagerWithIntegrationRevocation,
  processResourcePolicy,
  type SkillsLaunchAuthorization,
} from "./contract/index.js";
import {
  inspectManagedPiWorkerArtifact,
  issueInvocationAttachmentLaunchAuthorization,
} from "./launch/index.js";
import {
  CgroupDelegation,
  type CgroupDelegationState,
  LandlockAbi,
  type LandlockScopedState,
  type NativeProcessHostAdapterService,
  type NativeProcessHostObservedSnapshot,
  type NativeProcessHostProcess,
} from "./native-host/index.js";
import {
  PROCESS_HOST_REQUIRED_TARGET_LIMIT_BITMAP,
  processHostCapabilityBit,
} from "./native-host/protocol/index.js";
import {
  makeNativeProcessResourceManager,
  type NativeManagerRuntimeIdentity,
} from "./native-manager.js";
import {
  inspectSkillsPackage,
  SKILLS_LISTING_ARGUMENTS,
} from "./skills-authority.js";

type FakeBehavior =
  | "block_after_registration"
  | "fail_after_registration"
  | "fail_before_registration"
  | "running";

type FakeControl = {
  readonly complete: Effect.Effect<void>;
  readonly process: NativeProcessHostProcess;
};

type FakeHarness = {
  readonly adapter: NativeProcessHostAdapterService;
  readonly authorizations: (ProcessLaunchAuthorization | undefined)[];
  readonly calls: Ref.Ref<number>;
  readonly controls: FakeControl[];
  readonly events: string[];
  readonly hardLimits: { enabled: boolean };
  readonly prepared: Deferred.Deferred<true>;
  readonly selectedTiers: string[];
  readonly terminations: Ref.Ref<number>;
};

const darwinRuntime: NativeManagerRuntimeIdentity = {
  architecture: "arm64",
  platform: "darwin",
};

const cleanOutcome: ProcessCleanupOutcome = {
  proof: "cooperative_group_complete",
  state: "clean",
};

const unknownOutcome: ProcessCleanupOutcome = {
  reason: "cleanup_unknown",
  state: "unknown",
};

const noSignal: null = JSON.parse("null");

const cleanExit: ManagedProcessExit = {
  code: 0,
  signal: noSignal,
  state: "exited",
};

const testError = () =>
  makeNodeRuntimeError("transport_failed", "The fake native host failed.");

const observedSnapshot = (value: number): NativeProcessHostObservedSnapshot => {
  const metric = { state: "available" as const, value: BigInt(value) };
  const resources = {
    cpuTimeMilliseconds: metric,
    fileDescriptorCount: metric,
    ioReadBytes: metric,
    ioWriteBytes: metric,
    memoryBytes: metric,
    observedPeakRssBytes: metric,
    processCount: metric,
    rssBytes: metric,
    wallTimeMilliseconds: metric,
  };
  return {
    capabilityBitmap: processHostCapabilityBit.targetWallTimeLimit,
    host: resources,
    observedAt: "2026-08-12T00:00:00.000Z",
    target: resources,
  };
};

const request = (): ProcessResourceLaunchRequest => ({
  arguments_: ["status"],
  environment: { ["LANG"]: "C" },
  executable: "/usr/bin/git",
  limits: {
    maximumCpuTimeMilliseconds: 60_000,
    maximumMemoryBytes: 512 * 1024 * 1024,
    maximumProcessCount: 8,
    maximumWallTimeMilliseconds: 120_000,
  },
  owner: { commandId: "command_native_manager", kind: "git-inspection" },
  standardInput: "ignore",
  streamLimits: {
    maximumDataChunkBytes: 16 * 1024,
    maximumPendingInputBytes: 64 * 1024,
    maximumPendingOutputBytes: 256 * 1024,
  },
  workingDirectory: "/tmp",
});

const codexAuthorizationHooks = (
  overrides: Partial<CodexLaunchAuthorization> = {},
): CodexLaunchAuthorization => ({
  authorizationRevision: "authorization_revision_v1",
  fenceId: "fence_01",
  onLaunchFailed: () => Effect.void,
  onPreparedToStart: () => Effect.void,
  onTreeSettled: () => Effect.void,
  permitId: "permit_01",
  policy: {
    adapterVersion: "codex-0.1.0",
    sandboxPolicyRevision: "sandbox-v1",
    vouchPolicyRevision: "vouch-v1",
  },
  vouchTarget: {
    adapter: "codex",
    adapterVersion: "codex-0.1.0",
    executablePath: "/opt/codex/bin/codex",
    ownerKinds: ["codex-probe", "codex-session"],
    sandboxPolicyRevision: "sandbox-v1",
    sha256: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    vouchPolicyRevision: "vouch-v1",
  },
  ...overrides,
});

const codexRequest = (): ProcessResourceLaunchRequest => ({
  ...request(),
  executable: "/opt/codex/bin/codex",
  owner: { commandId: "command_codex_manager", kind: "codex-probe" },
});

const spawnCodex = (
  manager: ProcessResourceManagerService,
  request: ProcessResourceLaunchRequest,
  authorization: CodexLaunchAuthorization,
) =>
  (
    manager as ProcessResourceManagerService & {
      readonly [processResourceManagerAuthorizedSpawn]: (
        request: ProcessResourceLaunchRequest,
        authorization: { readonly codex: CodexLaunchAuthorization },
      ) => ReturnType<ProcessResourceManagerService["spawn"]>;
    }
  )[processResourceManagerAuthorizedSpawn](request, { codex: authorization });

const claudeCodeAuthorizationHooks = (
  overrides: Partial<CodexLaunchAuthorization> = {},
): CodexLaunchAuthorization => {
  const codex = codexAuthorizationHooks();
  return {
    ...codex,
    authorizationRevision: "7",
    policy: {
      adapterVersion: "claude-agent-sdk-v1",
      sandboxPolicyRevision: "adr-009-claude-read-v1",
      vouchPolicyRevision: "adr-009-claude-vouch-v1",
    },
    vouchTarget: {
      ...codex.vouchTarget,
      adapter: "claude-code",
      adapterVersion: "claude-agent-sdk-v1",
      executablePath: "/state/integrations/claude-code/abc/claude",
      ownerKinds: ["claude-code-session"],
      sandboxPolicyRevision: "adr-009-claude-read-v1",
      vouchPolicyRevision: "adr-009-claude-vouch-v1",
    },
    ...overrides,
  };
};

const claudeCodeRequest = (): ProcessResourceLaunchRequest => ({
  ...request(),
  executable: "/state/integrations/claude-code/abc/claude",
  owner: {
    commandId: "command_native_claude",
    kind: "claude-code-session",
    sessionId: "session_native_claude",
    workspaceId: "workspace_native_claude",
  },
});

const spawnAuthorized = (
  manager: ProcessResourceManagerService,
  request_: ProcessResourceLaunchRequest,
  authorization?: ProcessLaunchAuthorization,
) =>
  (
    manager as ProcessResourceManagerService & {
      readonly [processResourceManagerAuthorizedSpawn]: ProcessResourceManagerAuthorizedSpawn;
    }
  )[processResourceManagerAuthorizedSpawn](request_, authorization);

const spawnAttached = (
  manager: ProcessResourceManagerService,
  request_: ProcessResourceLaunchRequest,
  parentProcessOwnerId?: string,
) =>
  (
    manager as ProcessResourceManagerService & {
      readonly [processResourceManagerAuthorizedSpawn]: (
        request: ProcessResourceLaunchRequest,
        authorization?: ProcessLaunchAuthorization,
      ) => ReturnType<ProcessResourceManagerService["spawn"]>;
    }
  )[processResourceManagerAuthorizedSpawn](request_, {
    invocationAttachment: issueInvocationAttachmentLaunchAuthorization({
      attachmentId: "attachment_native_manager",
      lease: { close: Effect.void, descriptor: 5 },
      owner: request_.owner,
      ...(parentProcessOwnerId === undefined ? {} : { parentProcessOwnerId }),
    }),
  });

// Pi 0.99.2 and later sign Anthropic requests with workload identity
// federation when the environment sets these; neither Pi launch may carry
// them.
const anthropicFederationVariables = [
  "ANTHROPIC_FEDERATION_RULE_ID",
  "ANTHROPIC_IDENTITY_TOKEN_FILE",
  "ANTHROPIC_ORGANIZATION_ID",
] as const;

type PiRpcProbeRequest = ProcessResourceLaunchRequest & {
  readonly owner: ProcessResourceLaunchRequest["owner"] & {
    readonly commandId: string;
    readonly kind: "pi-rpc-probe";
    readonly sessionId: string;
  };
};

const piRpcRequest = (): PiRpcProbeRequest => ({
  ...request(),
  arguments_: [
    "/opt/pi/package/dist/cli.js",
    "--mode",
    "rpc",
    "--session-dir",
    "/tmp/maia-pi/sessions",
    "--session-id",
    "pi_native_01",
    "--no-tools",
    "--no-extensions",
    "--no-skills",
    "--no-prompt-templates",
    "--no-themes",
    "--no-context-files",
    "--no-approve",
    "--offline",
  ],
  environment: {
    ["HOME"]: "/tmp/maia-pi/home",
    ["LANG"]: "C",
    ["LC_ALL"]: "C",
    ["NO_COLOR"]: "1",
    ["NODE_DISABLE_COMPILE_CACHE"]: "1",
    ["PI_CODING_AGENT_DIR"]: "/tmp/maia-pi/agent",
    ["PI_CODING_AGENT_SESSION_DIR"]: "/tmp/maia-pi/sessions",
    ["PI_OFFLINE"]: "1",
    ["PI_TELEMETRY"]: "0",
    ["TMPDIR"]: "/tmp/maia-pi/tmp",
  },
  executable: "/opt/node-v24.22.1/bin/node",
  owner: {
    commandId: "command_pi_rpc_probe",
    kind: "pi-rpc-probe",
    sessionId: "session_pi_rpc_probe",
  },
  standardInput: "pipe",
  workingDirectory: "/tmp/maia-pi/empty",
});

const piRpcAuthorizationHooks = (
  launchRequest: PiRpcProbeRequest = piRpcRequest(),
  overrides: Partial<PiRpcLaunchAuthorization> = {},
): PiRpcLaunchAuthorization => ({
  artifact: {
    entryPath: "/opt/pi/package/dist/cli.js",
    entrySha256:
      "123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef0",
    interpreterPath: "/opt/node-v24.22.1/bin/node",
    interpreterSha256:
      "23456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef01",
    interpreterVersion: "24.22.1",
    packageClosureSha256:
      "3456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef012",
    packageName: "@mariozechner/pi-coding-agent",
    packageVersion: "0.1.0",
  },
  authorizationRevision: "pi_authorization_revision_v1",
  fenceId: "pi_fence_01",
  launchRequest,
  nativeSession: {
    activation: { kind: "fresh" },
    directory: "/tmp/maia-pi/sessions",
    id: "pi_native_01",
  },
  onLaunchFailed: () => Effect.void,
  onPreparedToStart: () => Effect.void,
  onTreeSettled: () => Effect.void,
  permitId: "pi_permit_01",
  policy: {
    adapterVersion: "pi-rpc-v1",
    conversationPolicyRevision: "pi-conversation-offline-v1",
    vouchPolicyRevision: "pi-vouch-v1",
  },
  ...overrides,
});

const spawnPiRpc = (
  manager: ProcessResourceManagerService,
  request: PiRpcProbeRequest,
  authorization: PiRpcLaunchAuthorization,
) =>
  (
    manager as ProcessResourceManagerService & {
      readonly [processResourceManagerAuthorizedSpawn]: (
        request: ProcessResourceLaunchRequest,
        authorization: { readonly piRpc: PiRpcLaunchAuthorization },
      ) => ReturnType<ProcessResourceManagerService["spawn"]>;
    }
  )[processResourceManagerAuthorizedSpawn](request, { piRpc: authorization });

const completeProcess = (
  cleanup: Deferred.Deferred<ProcessCleanupOutcome, NodeRuntimeError>,
  exit: Deferred.Deferred<ManagedProcessExit, NodeRuntimeError>,
  outcome: ProcessCleanupOutcome,
) =>
  Effect.all(
    [Deferred.succeed(cleanup, outcome), Deferred.succeed(exit, cleanExit)],
    { discard: true },
  );

type MakeFakeControlInput = {
  readonly capabilityBitmap: bigint;
  readonly outcome: ProcessCleanupOutcome;
  readonly snapshotValue?: number;
  readonly terminations: Ref.Ref<number>;
  readonly treeId: string;
};

const makeFakeControl = Effect.fn("NativeManagerTest.makeProcess")(function* (
  input: MakeFakeControlInput,
): Effect.fn.Return<FakeControl> {
  const cleanup = yield* Deferred.make<
    ProcessCleanupOutcome,
    NodeRuntimeError
  >();
  const exit = yield* Deferred.make<ManagedProcessExit, NodeRuntimeError>();
  const complete = completeProcess(cleanup, exit, input.outcome);
  return {
    complete,
    process: {
      capabilityBitmap: input.capabilityBitmap,
      cleanup: Deferred.await(cleanup),
      exit: Deferred.await(exit),
      latestSnapshot: Effect.succeed(
        input.snapshotValue === undefined
          ? undefined
          : observedSnapshot(input.snapshotValue),
      ),
      recentSnapshots: Effect.succeed([]),
      samplingDiagnostics: Effect.succeed({
        observedAtMilliseconds: [],
        retainedSampleCount: 0,
        sampleCount: 0,
      }),
      standardError: Stream.empty,
      standardOutput: Stream.empty,
      terminate: Ref.update(input.terminations, (count) => count + 1).pipe(
        Effect.andThen(complete),
        Effect.as(input.outcome),
      ),
      treeId: input.treeId,
    },
  };
});

type LaunchFakeInput = {
  readonly authorizations: (ProcessLaunchAuthorization | undefined)[];
  readonly behavior: FakeBehavior;
  readonly block: Deferred.Deferred<true>;
  readonly calls: Ref.Ref<number>;
  readonly controls: FakeControl[];
  readonly events: string[];
  readonly hardLimits: { enabled: boolean };
  readonly outcome: ProcessCleanupOutcome;
  readonly prepared: Deferred.Deferred<true>;
  readonly selectedTiers: string[];
  readonly snapshotValue?: number;
  readonly terminations: Ref.Ref<number>;
};

const launchFake = Effect.fn("NativeManagerTest.launchFake")(function* (
  input: LaunchFakeInput,
  launch: Parameters<NativeProcessHostAdapterService["launch"]>[0],
): Effect.fn.Return<NativeProcessHostProcess, NodeRuntimeError> {
  yield* Ref.update(input.calls, (count) => count + 1);
  input.authorizations.push(launch.authorization);
  input.events.push("launch");
  input.selectedTiers.push(launch.request.selectedTier);
  if (input.behavior === "fail_before_registration") {
    return yield* Effect.fail(testError());
  }
  const capabilityBitmap = input.hardLimits.enabled
    ? PROCESS_HOST_REQUIRED_TARGET_LIMIT_BITMAP |
      processHostCapabilityBit.survivorCleanup
    : processHostCapabilityBit.targetWallTimeLimit;
  const registration = yield* launch.registerPrepared({
    capabilityBitmap,
    selectedTier: launch.request.selectedTier,
    targetTriple: launch.targetTriple,
  });
  input.events.push("registered");
  yield* Deferred.succeed(input.prepared, true);
  if (input.behavior === "fail_after_registration") {
    return yield* Effect.fail(testError());
  }
  if (input.behavior === "block_after_registration") {
    yield* Deferred.await(input.block);
  }
  input.events.push("started");
  const control = yield* makeFakeControl({
    capabilityBitmap,
    outcome: input.outcome,
    ...(input.snapshotValue === undefined
      ? {}
      : { snapshotValue: input.snapshotValue }),
    terminations: input.terminations,
    treeId: registration.treeId,
  });
  input.controls.push(control);
  return control.process;
});

const makeFakeHarness = Effect.fn("NativeManagerTest.makeHarness")(function* (
  behavior: FakeBehavior = "running",
  outcome: ProcessCleanupOutcome = cleanOutcome,
  snapshotValue?: number,
): Effect.fn.Return<FakeHarness> {
  const input: LaunchFakeInput = {
    authorizations: [],
    behavior,
    block: yield* Deferred.make<true>(),
    calls: yield* Ref.make(0),
    controls: [],
    events: [],
    hardLimits: { enabled: false },
    outcome,
    prepared: yield* Deferred.make<true>(),
    selectedTiers: [],
    ...(snapshotValue === undefined ? {} : { snapshotValue }),
    terminations: yield* Ref.make(0),
  };
  return {
    adapter: {
      admissionAuthority: "process_resource_manager",
      launch: (launch) => launchFake(input, launch),
    },
    authorizations: input.authorizations,
    calls: input.calls,
    controls: input.controls,
    events: input.events,
    /** Opt in to a host that reports every hard limit, as cgroup v2 does. */
    hardLimits: input.hardLimits,
    prepared: input.prepared,
    selectedTiers: input.selectedTiers,
    terminations: input.terminations,
  };
});

type ManagerTestOptions = {
  readonly cgroupDelegation?: CgroupDelegationState;
  readonly landlockScoped?: LandlockScopedState;
  readonly runtimeIdentity?: NativeManagerRuntimeIdentity;
  readonly targetTriple?:
    "darwin-arm64" | "linux-arm64" | "linux-x64" | "win32-x64";
};

const hostFacts = (options: ManagerTestOptions = {}) =>
  Layer.mergeAll(
    Layer.succeed(
      CgroupDelegation,
      CgroupDelegation.of({
        state: Effect.succeed(options.cgroupDelegation ?? "delegated"),
      }),
    ),
    Layer.succeed(
      LandlockAbi,
      LandlockAbi.of({
        state: Effect.succeed(options.landlockScoped ?? "scoped"),
      }),
    ),
  );

const skillsArtifact = () =>
  Effect.runPromise(
    inspectSkillsPackage({ fromUrl: import.meta.url }).pipe(
      Effect.provide(NodeFileSystem.layer),
    ),
  );

const skillsRequest = (
  artifact: Awaited<ReturnType<typeof skillsArtifact>>,
  change: Partial<Omit<ProcessResourceLaunchRequest, "owner">> = {},
): SkillsLaunchAuthorization["launchRequest"] => ({
  ...request(),
  arguments_: [artifact.entryPath, ...SKILLS_LISTING_ARGUMENTS],
  environment: {
    ["DISABLE_TELEMETRY"]: "1",
    ["DO_NOT_TRACK"]: "1",
    ["NODE_DISABLE_COMPILE_CACHE"]: "1",
  },
  executable: artifact.interpreterPath,
  owner: {
    commandId: "command_native_skills",
    kind: "skills-listing" as const,
  },
  standardInput: "ignore" as const,
  ...change,
});

const linuxTarget: ManagerTestOptions = {
  runtimeIdentity: { architecture: "x64", platform: "linux" },
  targetTriple: "linux-x64",
};

const withManager = <TValue, TError>(
  harness: FakeHarness,
  use: (
    manager: ProcessResourceManagerService,
  ) => Effect.Effect<TValue, TError, Scope.Scope>,
  options: ManagerTestOptions = {},
) =>
  Effect.scoped(
    makeNativeProcessResourceManager(
      harness.adapter,
      options.targetTriple ?? "darwin-arm64",
      options.runtimeIdentity ?? darwinRuntime,
    ).pipe(Effect.flatMap(use)),
  ).pipe(Effect.provide(hostFacts(options)));

const launchSkills = (
  launchRequest: ReturnType<typeof skillsRequest>,
  authorization: ProcessLaunchAuthorization | undefined,
  options: ManagerTestOptions = linuxTarget,
) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const harness = yield* makeFakeHarness();
      harness.hardLimits.enabled = true;
      const outcome = yield* withManager(
        harness,
        (manager) => {
          const authorized = manager as ProcessResourceManagerService & {
            readonly [processResourceManagerAuthorizedSpawn]: ProcessResourceManagerAuthorizedSpawn;
          };
          return Effect.result(
            authorized[processResourceManagerAuthorizedSpawn](
              launchRequest,
              authorization,
            ),
          );
        },
        options,
      );
      return {
        calls: yield* Ref.get(harness.calls),
        outcome,
        tiers: harness.selectedTiers,
      };
    }),
  );

const waitForActiveCount = Effect.fn("NativeManagerTest.waitForActive")(
  function* (
    manager: ProcessResourceManagerService,
    expected: number,
    remaining = 100,
  ): Effect.fn.Return<void, NodeRuntimeError> {
    if ((yield* manager.activeCount) === expected) return;
    if (remaining === 0) return yield* Effect.fail(testError());
    yield* Effect.yieldNow;
    return yield* waitForActiveCount(manager, expected, remaining - 1);
  },
);

const waitForHealth = Effect.fn("NativeManagerTest.waitForHealth")(function* (
  manager: ProcessResourceManagerService,
  predicate: (health: ProcessResourceManagerHealth) => boolean,
  remaining = 1000,
): Effect.fn.Return<ProcessResourceManagerHealth, NodeRuntimeError> {
  const health = yield* manager.health;
  if (predicate(health)) return health;
  if (remaining === 0) return yield* Effect.fail(testError());
  yield* Effect.yieldNow;
  return yield* waitForHealth(manager, predicate, remaining - 1);
});

const requireControl = (harness: FakeHarness): FakeControl => {
  const control = harness.controls.at(0);
  if (control === undefined) throw new Error("fake control missing");
  return control;
};

const terminateManaged = (process_: ManagedProcess) =>
  process_.control === "process"
    ? process_.terminate
    : Effect.fail(testError());

const protocolAcceptsHealth = (health: ProcessResourceManagerHealth): boolean =>
  localNodeStatusResultSchema.safeParse({
    instanceId: "instance_native_manager",
    lifecycle: "ready",
    method: "node.status",
    pid: 42,
    processResources: health,
    profile: "default",
    startedAt: "2026-08-12T00:00:00.000Z",
    storage: {
      integrity: "ok",
      journalMode: "wal",
      schemaTag: "maia.node-storage/v9",
      schemaVersion: 9,
    },
  }).success;

describe("native ProcessResourceManager integration", () => {
  it("keeps the multi-PGID compatibility tier limited to Codex and Claude Code", async () => {
    const selectedTiers = await Effect.runPromise(
      Effect.gen(function* () {
        const harness = yield* makeFakeHarness();
        return yield* withManager(harness, (manager) =>
          Effect.gen(function* () {
            const git = yield* manager.spawn(request());
            yield* terminateManaged(git);
            const codexHooks = codexAuthorizationHooks();
            const codex = yield* spawnCodex(
              manager,
              {
                ...request(),
                executable: codexHooks.vouchTarget.executablePath,
                owner: {
                  commandId: "command_native_codex",
                  kind: "codex-session",
                  sessionId: "session_native_codex",
                  workspaceId: "workspace_native_codex",
                },
              },
              codexHooks,
            );
            yield* terminateManaged(codex);
            const claudeCode = yield* spawnAuthorized(
              manager,
              claudeCodeRequest(),
              { claudeCode: claudeCodeAuthorizationHooks() },
            );
            yield* terminateManaged(claudeCode);
            return harness.selectedTiers;
          }),
        );
      }),
    );

    expect(selectedTiers).toEqual([
      "vouched_runtime",
      "cooperative_multi_pgid",
      "cooperative_multi_pgid",
    ]);
  });

  it("runs every owner but a person's Terminal under hard containment on a Linux host", async () => {
    const selectedTiers = await Effect.runPromise(
      Effect.gen(function* () {
        const harness = yield* makeFakeHarness();
        harness.hardLimits.enabled = true;
        return yield* withManager(
          harness,
          (manager) =>
            Effect.gen(function* () {
              const git = yield* manager.spawn(request());
              yield* terminateManaged(git);
              const codexHooks = codexAuthorizationHooks();
              const codex = yield* spawnCodex(
                manager,
                {
                  ...request(),
                  executable: codexHooks.vouchTarget.executablePath,
                  owner: {
                    commandId: "command_linux_codex",
                    kind: "codex-session",
                    sessionId: "session_linux_codex",
                    workspaceId: "workspace_linux_codex",
                  },
                },
                codexHooks,
              );
              yield* terminateManaged(codex);
              const claudeCode = yield* spawnAuthorized(
                manager,
                claudeCodeRequest(),
                { claudeCode: claudeCodeAuthorizationHooks() },
              );
              yield* terminateManaged(claudeCode);
              return harness.selectedTiers;
            }),
          {
            runtimeIdentity: { architecture: "x64", platform: "linux" },
            targetTriple: "linux-x64",
          },
        );
      }),
    );

    expect(selectedTiers).toEqual([
      "hard_containment",
      "hard_containment",
      "hard_containment",
    ]);
  });

  it("launches Claude Code only under its own exact authorization", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const harness = yield* makeFakeHarness();
        return yield* withManager(harness, (manager) =>
          Effect.gen(function* () {
            const claude = claudeCodeAuthorizationHooks();
            const attempts = [
              manager.spawn(claudeCodeRequest()),
              spawnAuthorized(manager, claudeCodeRequest(), {
                codex: codexAuthorizationHooks(),
              }),
              spawnAuthorized(manager, claudeCodeRequest(), {
                claudeCode: claude,
                codex: codexAuthorizationHooks(),
              }),
              spawnAuthorized(
                manager,
                { ...claudeCodeRequest(), executable: "/tmp/other/claude" },
                { claudeCode: claude },
              ),
              spawnAuthorized(manager, codexRequest(), { claudeCode: claude }),
              spawnAuthorized(manager, claudeCodeRequest(), {
                claudeCode: claudeCodeAuthorizationHooks({
                  vouchTarget: { ...claude.vouchTarget, adapter: "codex" },
                }),
              }),
            ];
            return {
              denied: yield* Effect.forEach(attempts, (attempt) =>
                Effect.result(attempt).pipe(
                  Effect.map((outcome) => outcome._tag),
                ),
              ),
              events: harness.events,
            };
          }),
        );
      }),
    );

    expect(result.denied).toEqual([
      "Failure",
      "Failure",
      "Failure",
      "Failure",
      "Failure",
      "Failure",
    ]);
    expect(result.events).toEqual([]);
  });

  it("revokes Claude Code trees by integration without touching Codex trees", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const harness = yield* makeFakeHarness();
        const reasons = yield* Ref.make<readonly string[]>([]);
        const record = (vendor: string) => (reason: string) =>
          Ref.update(reasons, (current) => [...current, `${vendor}:${reason}`]);
        return yield* withManager(harness, (manager) =>
          Effect.gen(function* () {
            const codex = yield* spawnCodex(
              manager,
              codexRequest(),
              codexAuthorizationHooks({
                authorizationRevision: "7",
                onTreeSettled: record("codex"),
              }),
            );
            yield* spawnAuthorized(manager, claudeCodeRequest(), {
              claudeCode: claudeCodeAuthorizationHooks({
                onTreeSettled: record("claude-code"),
              }),
            });
            const cleanup = yield* (
              manager as ProcessResourceManagerWithIntegrationRevocation
            )[processResourceManagerRevokeIntegrationAuthorization]({
              authorizationRevision: "7",
              integration: "claude-code",
            });
            const settled = yield* Ref.get(reasons);
            yield* terminateManaged(codex);
            return { cleanup, settled };
          }),
        );
      }),
    );

    expect(result).toEqual({
      cleanup: { matchedTrees: 1, state: "clean" },
      settled: ["claude-code:revoked_after_start"],
    });
  });

  it("requires exact private launch authority for managed Pi workers", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const harness = yield* makeFakeHarness();
        const outcome = yield* withManager(harness, (manager) =>
          Effect.result(
            manager.spawn({
              ...request(),
              owner: {
                commandId: "command_native_managed_pi",
                kind: "pi-managed-session",
                sessionId: "session_native_managed_pi",
                workspaceId: "workspace_native_managed_pi",
              },
              standardInput: "pipe",
            }),
          ),
        );
        return { outcome, selectedTiers: harness.selectedTiers };
      }),
    );

    expect(result.outcome._tag).toBe("Failure");
    expect(result.selectedTiers).toEqual([]);
  });

  it("selects only hard containment for an artifact-authorized managed Pi worker", async () => {
    const artifact = inspectManagedPiWorkerArtifact({
      entryPath: fileURLToPath(
        import.meta.resolve("@maiaos/agent/managed-worker"),
      ),
    });
    const launchRequest = {
      ...request(),
      arguments_: [artifact.entryPath],
      environment: { ["LANG"]: "C", ["LC_ALL"]: "C" },
      executable: artifact.interpreterPath,
      owner: {
        commandId: "command_native_managed_pi",
        kind: "pi-managed-session" as const,
        sessionId: "session_native_managed_pi",
        workspaceId: "workspace_native_managed_pi",
      },
      standardInput: "pipe" as const,
    };
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const harness = yield* makeFakeHarness();
        const outcome = yield* withManager(harness, (manager) => {
          const authorized = manager as ProcessResourceManagerService & {
            readonly [processResourceManagerAuthorizedSpawn]: ProcessResourceManagerAuthorizedSpawn;
          };
          return Effect.result(
            authorized[processResourceManagerAuthorizedSpawn](launchRequest, {
              managedPi: { artifact, launchRequest },
            }),
          );
        });
        return { outcome, selectedTiers: harness.selectedTiers };
      }),
    );

    expect(result.outcome._tag).toBe("Failure");
    expect(result.selectedTiers).toEqual(["hard_containment"]);
  });

  it("admits exact Windows hard containment for managed Pi", async () => {
    const artifact = inspectManagedPiWorkerArtifact({
      entryPath: fileURLToPath(
        import.meta.resolve("@maiaos/agent/managed-worker"),
      ),
    });
    const launchRequest = {
      ...request(),
      arguments_: [artifact.entryPath],
      environment: { ["LANG"]: "C", ["LC_ALL"]: "C" },
      executable: artifact.interpreterPath,
      owner: {
        commandId: "command_windows_managed_pi",
        kind: "pi-managed-session" as const,
        sessionId: "session_windows_managed_pi",
        workspaceId: "workspace_windows_managed_pi",
      },
      standardInput: "pipe" as const,
    };
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const harness = yield* makeFakeHarness();
        const outcome = yield* withManager(
          harness,
          (manager) => {
            const authorized = manager as ProcessResourceManagerService & {
              readonly [processResourceManagerAuthorizedSpawn]: ProcessResourceManagerAuthorizedSpawn;
            };
            return Effect.result(
              authorized[processResourceManagerAuthorizedSpawn](launchRequest, {
                managedPi: { artifact, launchRequest },
              }),
            );
          },
          {
            runtimeIdentity: { architecture: "x64", platform: "win32" },
            targetTriple: "win32-x64",
          },
        );
        return {
          calls: yield* Ref.get(harness.calls),
          outcome,
          selectedTiers: harness.selectedTiers,
        };
      }),
    );

    expect(result.calls).toBe(1);
    expect(result.outcome._tag).toBe("Failure");
    expect(result.selectedTiers).toEqual(["hard_containment"]);
  });

  describe("the bundled Skills listing", () => {
    it("admits the exact request under hard containment on Linux", async () => {
      const artifact = await skillsArtifact();
      const launchRequest = skillsRequest(artifact);
      const result = await launchSkills(launchRequest, {
        skills: { artifact, launchRequest },
      });
      expect(result.tiers).toEqual(["hard_containment"]);
      expect(result.outcome._tag).toBe("Success");
      expect(artifact.interpreterSha256).toMatch(/^[0-9a-f]{64}$/u);
    });

    it("never starts on macOS, which cannot contain it", async () => {
      const artifact = await skillsArtifact();
      const launchRequest = skillsRequest(artifact);
      const result = await launchSkills(
        launchRequest,
        { skills: { artifact, launchRequest } },
        {},
      );
      expect(result.outcome._tag).toBe("Failure");
      expect(result.calls).toBe(0);
    });

    it("never starts on Windows, which the manager contains but this listing does not target", async () => {
      const artifact = await skillsArtifact();
      const launchRequest = skillsRequest(artifact);
      const result = await launchSkills(
        launchRequest,
        { skills: { artifact, launchRequest } },
        {
          runtimeIdentity: { architecture: "x64", platform: "win32" },
          targetTriple: "win32-x64",
        },
      );
      expect(result.outcome._tag).toBe("Failure");
      expect(result.calls).toBe(0);
    });

    it("refuses a launch without its authorization", async () => {
      const artifact = await skillsArtifact();
      const result = await launchSkills(skillsRequest(artifact), {});
      expect(result.outcome._tag).toBe("Failure");
      expect(result.tiers).toEqual([]);
    });

    it("refuses a launch that differs from its authorization", async () => {
      const artifact = await skillsArtifact();
      const result = await launchSkills(
        skillsRequest(artifact, {
          arguments_: [artifact.entryPath, "add", "x"],
        }),
        { skills: { artifact, launchRequest: skillsRequest(artifact) } },
      );
      expect(result.outcome._tag).toBe("Failure");
      expect(result.tiers).toEqual([]);
    });

    it("refuses a launch after a package file changed", async () => {
      const artifact = await skillsArtifact();
      const launchRequest = skillsRequest(artifact);
      const changed = {
        ...artifact,
        closureSha256: "0".repeat(64),
      };
      const result = await launchSkills(launchRequest, {
        skills: { artifact: changed, launchRequest },
      });
      expect(result.outcome._tag).toBe("Failure");
      expect(
        result.outcome._tag === "Failure" ? result.outcome.failure.message : "",
      ).toMatch(/changed before process start/u);
    });
  });

  it("keeps public Codex spawn working for static target composition", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const harness = yield* makeFakeHarness();
        return yield* withManager(harness, (manager) =>
          Effect.gen(function* () {
            const process_ = yield* manager.spawn(codexRequest());
            yield* terminateManaged(process_);
            return {
              active: yield* manager.activeCount,
              selectedTiers: harness.selectedTiers,
            };
          }),
        );
      }),
    );

    expect(result).toEqual({
      active: 0,
      selectedTiers: ["cooperative_multi_pgid"],
    });
  });

  it("blocks start when codex pre-start authorization rejects", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const harness = yield* makeFakeHarness();
        const hooks = codexAuthorizationHooks({
          onPreparedToStart: () => Effect.fail(testError()),
        });
        return yield* withManager(harness, (manager) =>
          Effect.gen(function* () {
            const launch = yield* Effect.result(
              spawnCodex(manager, codexRequest(), hooks),
            );
            return {
              active: yield* manager.activeCount,
              events: harness.events,
              launch,
            };
          }),
        );
      }),
    );

    expect(result.active).toBe(1);
    expect(result.events).toEqual(["launch"]);
    expect(result.launch).toMatchObject({
      _tag: "Failure",
      failure: { code: "transport_failed" },
    });
  });

  it("settles codex permits as completed after clean exit", async () => {
    const settled = await Effect.runPromise(
      Effect.gen(function* () {
        const harness = yield* makeFakeHarness();
        const reasons = yield* Ref.make<readonly string[]>([]);
        const hooks = codexAuthorizationHooks({
          onTreeSettled: (reason) =>
            Ref.update(reasons, (current) => [...current, reason]),
        });
        return yield* withManager(harness, (manager) =>
          Effect.gen(function* () {
            const process_ = yield* spawnCodex(manager, codexRequest(), hooks);
            yield* terminateManaged(process_);
            return yield* Ref.get(reasons);
          }),
        );
      }),
    );

    expect(settled).toEqual(["completed"]);
  });

  it("settles codex permits as failed when launch fails before registration", async () => {
    const reasons = await Effect.runPromise(
      Effect.gen(function* () {
        const harness = yield* makeFakeHarness("fail_before_registration");
        const settled = yield* Ref.make<readonly string[]>([]);
        const hooks = codexAuthorizationHooks({
          onLaunchFailed: (reason) =>
            Ref.update(settled, (current) => [...current, reason]),
        });
        yield* withManager(harness, (manager) =>
          Effect.result(spawnCodex(manager, codexRequest(), hooks)).pipe(
            Effect.asVoid,
          ),
        );
        return yield* Ref.get(settled);
      }),
    );

    expect(reasons).toEqual(["failed"]);
  });

  it("default-denies Pi RPC probes before native preparation", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const harness = yield* makeFakeHarness();
        const failure = yield* withManager(harness, (manager) =>
          Effect.result(manager.spawn(piRpcRequest())),
        );
        return { calls: yield* Ref.get(harness.calls), failure };
      }),
    );

    expect(result.calls).toBe(0);
    expect(result.failure).toMatchObject({
      _tag: "Failure",
      failure: { code: "transport_failed" },
    });
  });

  it("rejects a Pi permit that carries ambient Node preload authority", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const harness = yield* makeFakeHarness();
        const base = piRpcRequest();
        const request_: PiRpcProbeRequest = {
          ...base,
          environment: {
            ...base.environment,
            ["NODE_OPTIONS"]: "--require=/private/tmp/ambient.js",
          },
        };
        const failure = yield* withManager(harness, (manager) =>
          Effect.result(
            spawnPiRpc(manager, request_, piRpcAuthorizationHooks(request_)),
          ),
        );
        return { calls: yield* Ref.get(harness.calls), failure };
      }),
    );

    expect(result.calls).toBe(0);
    expect(result.failure).toMatchObject({
      _tag: "Failure",
      failure: { code: "transport_failed" },
    });
  });

  it.each(anthropicFederationVariables)(
    "rejects a Pi permit that carries the ambient %s",
    async (name) => {
      const result = await Effect.runPromise(
        Effect.gen(function* () {
          const harness = yield* makeFakeHarness();
          const base = piRpcRequest();
          const request_: PiRpcProbeRequest = {
            ...base,
            environment: { ...base.environment, [name]: `/ambient/${name}` },
          };
          const failure = yield* withManager(harness, (manager) =>
            Effect.result(
              spawnPiRpc(manager, request_, piRpcAuthorizationHooks(request_)),
            ),
          );
          return { calls: yield* Ref.get(harness.calls), failure };
        }),
      );

      expect(result.calls).toBe(0);
      expect(result.failure).toMatchObject({
        _tag: "Failure",
        failure: { code: "transport_failed" },
      });
    },
  );

  it.each(anthropicFederationVariables)(
    "rejects a managed Pi worker launch that carries the ambient %s",
    async (name) => {
      const artifact = inspectManagedPiWorkerArtifact({
        entryPath: fileURLToPath(
          import.meta.resolve("@maiaos/agent/managed-worker"),
        ),
      });
      const launchRequest = {
        ...request(),
        arguments_: [artifact.entryPath],
        environment: {
          ["LANG"]: "C",
          ["LC_ALL"]: "C",
          [name]: `/ambient/${name}`,
        },
        executable: artifact.interpreterPath,
        owner: {
          commandId: "command_native_managed_pi",
          kind: "pi-managed-session" as const,
          sessionId: "session_native_managed_pi",
          workspaceId: "workspace_native_managed_pi",
        },
        standardInput: "pipe" as const,
      };
      const result = await Effect.runPromise(
        Effect.gen(function* () {
          const harness = yield* makeFakeHarness();
          const outcome = yield* withManager(harness, (manager) => {
            const authorized = manager as ProcessResourceManagerService & {
              readonly [processResourceManagerAuthorizedSpawn]: ProcessResourceManagerAuthorizedSpawn;
            };
            return Effect.result(
              authorized[processResourceManagerAuthorizedSpawn](launchRequest, {
                managedPi: { artifact, launchRequest },
              }),
            );
          });
          return {
            calls: yield* Ref.get(harness.calls),
            outcome,
            selectedTiers: harness.selectedTiers,
          };
        }),
      );

      expect(result.outcome._tag).toBe("Failure");
      expect(result.calls).toBe(0);
      expect(result.selectedTiers).toEqual([]);
    },
  );

  it("selects Pi tier 5 authority and revalidates after PREPARED before START", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const harness = yield* makeFakeHarness();
        const request_ = piRpcRequest();
        const authorization = piRpcAuthorizationHooks(request_, {
          onPreparedToStart: () =>
            Effect.sync(() => {
              harness.events.push("revalidated");
            }),
        });
        return yield* withManager(harness, (manager) =>
          Effect.gen(function* () {
            const process_ = yield* spawnPiRpc(
              manager,
              request_,
              authorization,
            );
            yield* terminateManaged(process_);
            return {
              events: harness.events,
              selectedTiers: harness.selectedTiers,
            };
          }),
        );
      }),
    );

    expect(result).toEqual({
      events: ["launch", "revalidated", "registered", "started"],
      selectedTiers: ["cooperative_pi_rpc_conversation"],
    });
  });

  it("denies Pi START when composite authorization revalidation fails", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const harness = yield* makeFakeHarness();
        const request_ = piRpcRequest();
        const authorization = piRpcAuthorizationHooks(request_, {
          onPreparedToStart: () => Effect.fail(testError()),
        });
        const failure = yield* withManager(harness, (manager) =>
          Effect.result(spawnPiRpc(manager, request_, authorization)),
        );
        return { events: harness.events, failure };
      }),
    );

    expect(result.events).toEqual(["launch"]);
    expect(result.failure).toMatchObject({
      _tag: "Failure",
      failure: { code: "transport_failed" },
    });
  });

  it("revokes every live Pi tree sharing the retained authorization revision", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const harness = yield* makeFakeHarness();
        const reasons = yield* Ref.make<readonly string[]>([]);
        const request_ = piRpcRequest();
        const authorization = piRpcAuthorizationHooks(request_, {
          onTreeSettled: (reason) =>
            Ref.update(reasons, (current) => [...current, reason]),
        });
        return yield* withManager(harness, (manager) =>
          Effect.gen(function* () {
            yield* spawnPiRpc(manager, request_, authorization);
            yield* spawnPiRpc(manager, request_, {
              ...authorization,
              fenceId: "pi_rpc_fence_second",
              permitId: "pi_rpc_permit_second",
            });
            const cleanup = yield* (
              manager as ProcessResourceManagerService & {
                readonly [processResourceManagerRevokePiRpcAuthorization]: (
                  authorizationRevision: string,
                ) => Effect.Effect<{
                  readonly matchedTrees: number;
                  readonly state: "clean" | "cleanup_unknown";
                }>;
              }
            )[processResourceManagerRevokePiRpcAuthorization](
              authorization.authorizationRevision,
            );
            return { cleanup, reasons: yield* Ref.get(reasons) };
          }),
        );
      }),
    );

    expect(result).toEqual({
      cleanup: { matchedTrees: 2, state: "clean" },
      reasons: ["revoked_after_start", "revoked_after_start"],
    });
  });

  it("registers before start and releases a clean tree", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const harness = yield* makeFakeHarness();
        return yield* withManager(harness, (manager) =>
          Effect.gen(function* () {
            const process_ = yield* manager.spawn(request());
            const activeBefore = yield* manager.activeCount;
            const cleanup = yield* terminateManaged(process_);
            return {
              activeAfter: yield* manager.activeCount,
              activeBefore,
              cleanup,
              events: harness.events,
            };
          }),
        );
      }),
    );

    expect(result).toEqual({
      activeAfter: 0,
      activeBefore: 1,
      cleanup: cleanOutcome,
      events: ["launch", "registered", "started"],
    });
  });

  it("reports missing cgroup delegation or Landlock scopes on Linux only", async () => {
    const healthFor = (
      targetTriple: NonNullable<ManagerTestOptions["targetTriple"]>,
      cgroupDelegation: CgroupDelegationState,
      landlockScoped: LandlockScopedState = "scoped",
    ) =>
      Effect.gen(function* () {
        const harness = yield* makeFakeHarness();
        return yield* withManager(harness, (manager) => manager.health, {
          cgroupDelegation,
          landlockScoped,
          targetTriple,
        });
      });
    const result = await Effect.runPromise(
      Effect.all({
        darwin: healthFor("darwin-arm64", "cgroup_delegation_unavailable"),
        linuxArmUndelegated: healthFor(
          "linux-arm64",
          "cgroup_delegation_unavailable",
        ),
        linuxDelegated: healthFor("linux-x64", "delegated"),
        linuxOldKernel: healthFor(
          "linux-x64",
          "delegated",
          "landlock_scoped_unavailable",
        ),
        linuxUndelegated: healthFor(
          "linux-x64",
          "cgroup_delegation_unavailable",
        ),
        windows: healthFor("win32-x64", "cgroup_delegation_unavailable"),
      }),
    );

    expect(result.linuxDelegated).toMatchObject({
      admission: { state: "available" },
      capability: {
        hardLimitEnforcement: "enforced",
        mode: "hard_containment",
      },
      nextStep: "none",
      pressure: "healthy",
    });
    expect(result.linuxOldKernel).toMatchObject({
      admission: { state: "unavailable" },
      nextStep: "upgrade_kernel",
      pressure: "landlock_scoped_unavailable",
    });
    [result.linuxUndelegated, result.linuxArmUndelegated].forEach(
      (undelegated) => {
        expect(undelegated).toMatchObject({
          admission: {
            availableTrees: processResourcePolicy.maximumActiveTrees,
            state: "unavailable",
            usedTrees: 0,
          },
          capability: {
            hardLimitEnforcement: "unavailable",
            mode: "unavailable",
          },
          nextStep: "run_node_in_delegated_cgroup",
          pressure: "cgroup_delegation_unavailable",
        });
      },
    );
    expect(result.darwin).toMatchObject({
      capability: { mode: "macos_cooperative" },
      pressure: "healthy",
    });
    expect(result.windows).toMatchObject({
      capability: {
        hardLimitEnforcement: "enforced",
        mode: "hard_containment",
      },
      pressure: "healthy",
    });
    expect(Object.values(result).every(protocolAcceptsHealth)).toBe(true);
  });

  it("settles a clean natural exit through the Effect-owned watcher", async () => {
    const active = await Effect.runPromise(
      Effect.gen(function* () {
        const harness = yield* makeFakeHarness();
        return yield* withManager(harness, (manager) =>
          Effect.gen(function* () {
            yield* manager.spawn(request());
            yield* requireControl(harness).complete;
            yield* waitForActiveCount(manager, 0);
            return yield* manager.activeCount;
          }),
        );
      }),
    );

    expect(active).toBe(0);
  });

  it("retains and fences cleanup_unknown state", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const harness = yield* makeFakeHarness("running", unknownOutcome);
        return yield* withManager(harness, (manager) =>
          Effect.gen(function* () {
            const process_ = yield* manager.spawn(request());
            const cleanup = yield* terminateManaged(process_);
            const snapshot = yield* process_.latestSnapshot;
            return {
              active: yield* manager.activeCount,
              cleanup,
              snapshot: snapshot.cleanup,
            };
          }),
        );
      }),
    );

    expect(result).toEqual({
      active: 1,
      cleanup: unknownOutcome,
      snapshot: { reason: "manual", state: "cleanup_unknown" },
    });
  });

  it("releases pre-registration failures without exhausting admission", async () => {
    const calls = await Effect.runPromise(
      Effect.gen(function* () {
        const harness = yield* makeFakeHarness("fail_before_registration");
        yield* withManager(harness, (manager) =>
          Effect.forEach(
            Array.from({
              length: processResourcePolicy.maximumActiveTrees + 2,
            }),
            () => Effect.result(manager.spawn(request())),
            { discard: true },
          ),
        );
        return yield* Ref.get(harness.calls);
      }),
    );

    expect(calls).toBe(processResourcePolicy.maximumActiveTrees + 2);
  });

  it("fences every post-registration unknown and rejects over-capacity work", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const harness = yield* makeFakeHarness("fail_after_registration");
        const active = yield* withManager(harness, (manager) =>
          Effect.gen(function* () {
            yield* Effect.forEach(
              Array.from({
                length: processResourcePolicy.maximumActiveTrees + 1,
              }),
              () => Effect.result(manager.spawn(request())),
              { discard: true },
            );
            return yield* manager.activeCount;
          }),
        );
        return { active, calls: yield* Ref.get(harness.calls) };
      }),
    );

    expect(result).toEqual({
      active: processResourcePolicy.maximumActiveTrees,
      calls: processResourcePolicy.maximumActiveTrees,
    });
  });

  it("keeps repeated clean and unknown settlement bounded without permit, fiber, entry, or queue leaks", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const cleanHarness = yield* makeFakeHarness();
        const clean = yield* withManager(cleanHarness, (manager) =>
          Effect.gen(function* () {
            yield* Effect.forEach(
              Array.from({ length: 256 }),
              () =>
                manager.spawn(request()).pipe(Effect.flatMap(terminateManaged)),
              { discard: true },
            );
            return yield* waitForHealth(
              manager,
              (health) => health.supervision.watcherFibers === 0,
            );
          }),
        );

        const unknownHarness = yield* makeFakeHarness(
          "running",
          unknownOutcome,
        );
        const unknown = yield* withManager(unknownHarness, (manager) =>
          Effect.gen(function* () {
            yield* Effect.forEach(
              Array.from({
                length: processResourcePolicy.maximumActiveTrees + 32,
              }),
              () =>
                manager
                  .spawn(request())
                  .pipe(Effect.flatMap(terminateManaged), Effect.result),
              { discard: true },
            );
            return yield* waitForHealth(
              manager,
              (health) => health.supervision.watcherFibers === 0,
            );
          }),
        );
        return {
          clean,
          cleanCalls: yield* Ref.get(cleanHarness.calls),
          unknown,
          unknownCalls: yield* Ref.get(unknownHarness.calls),
        };
      }),
    );

    expect(result.clean).toMatchObject({
      activeTrees: 0,
      admission: {
        availableTrees: processResourcePolicy.maximumActiveTrees,
        queuedSpawns: 0,
        state: "available",
        usedTrees: 0,
      },
      cleanupUnknownTrees: 0,
      fencedTrees: 0,
      pressure: "healthy",
      supervision: { trackedTrees: 0, watcherFibers: 0 },
    });
    expect(result.cleanCalls).toBe(256);
    expect(result.unknown).toMatchObject({
      activeTrees: 0,
      admission: {
        availableTrees: 0,
        queuedSpawns: 0,
        state: "degraded",
        usedTrees: processResourcePolicy.maximumActiveTrees,
      },
      cleanupUnknownTrees: processResourcePolicy.maximumActiveTrees,
      fencedTrees: processResourcePolicy.maximumActiveTrees,
      nextStep: "inspect_cleanup_unknown",
      pressure: "cleanup_unknown",
      supervision: {
        trackedTrees: processResourcePolicy.maximumActiveTrees,
        watcherFibers: 0,
      },
    });
    expect(result.unknownCalls).toBe(processResourcePolicy.maximumActiveTrees);
  });

  it("keeps one valid accounting snapshot throughout concurrent status, settlement, and churn", async () => {
    const samples = await Effect.runPromise(
      Effect.gen(function* () {
        const harness = yield* makeFakeHarness();
        return yield* withManager(harness, (manager) =>
          Effect.gen(function* () {
            const observed = yield* Ref.make<ProcessResourceManagerHealth[]>(
              [],
            );
            const sample = manager.health.pipe(
              Effect.flatMap((health) =>
                Ref.update(observed, (current) => [...current, health]),
              ),
              Effect.andThen(Effect.yieldNow),
            );
            const churn = Effect.forEach(
              Array.from({ length: 128 }),
              () =>
                Effect.gen(function* () {
                  const process_ = yield* manager.spawn(request());
                  yield* sample;
                  yield* terminateManaged(process_);
                  yield* sample;
                }),
              { concurrency: 16, discard: true },
            );
            const status = Effect.forEach(
              Array.from({ length: 256 }),
              () => sample,
              { concurrency: 8, discard: true },
            );
            yield* Effect.all([churn, status], {
              concurrency: 2,
              discard: true,
            });
            yield* waitForHealth(
              manager,
              (health) =>
                health.admission.usedTrees === 0 &&
                health.supervision.watcherFibers === 0,
            );
            yield* sample;
            return yield* Ref.get(observed);
          }),
        );
      }),
    );

    expect(samples.length).toBeGreaterThan(256);
    expect(
      samples.every(
        (health) =>
          health.admission.usedTrees + health.admission.availableTrees ===
            health.admission.capacity &&
          health.activeTrees + health.cleanupUnknownTrees ===
            health.supervision.trackedTrees &&
          health.supervision.trackedTrees <= health.admission.usedTrees &&
          health.fencedTrees <= health.cleanupUnknownTrees &&
          health.observations.treeCount === health.supervision.trackedTrees &&
          health.supervision.watcherFibers <=
            processResourcePolicy.maximumActiveTrees &&
          protocolAcceptsHealth(health),
      ),
    ).toBe(true);
    expect(samples.at(-1)).toMatchObject({
      activeTrees: 0,
      admission: { availableTrees: 128, usedTrees: 0 },
      cleanupUnknownTrees: 0,
      fencedTrees: 0,
      observations: { treeCount: 0 },
      supervision: { trackedTrees: 0, watcherFibers: 0 },
    });
  });

  it("escalates latest sampled CPU and RSS pressure without enabling termination", async () => {
    const health = await Effect.runPromise(
      Effect.gen(function* () {
        const harness = yield* makeFakeHarness(
          "running",
          cleanOutcome,
          700 * 1024 * 1024,
        );
        return yield* withManager(harness, (manager) =>
          Effect.gen(function* () {
            const process_ = yield* manager.spawn(request());
            const observed = yield* manager.health;
            yield* terminateManaged(process_);
            return observed;
          }),
        );
      }),
    );

    expect(health).toMatchObject({
      capability: { observedPressureTermination: "disabled" },
      nextStep: "inspect_observed_pressure",
      observations: {
        cpuTimeMilliseconds: { state: "available", warningTrees: 1 },
        fileDescriptorCount: {
          budget: "unavailable_not_declared",
          warningTrees: 0,
        },
        observedPeakRssBytes: { state: "available", warningTrees: 1 },
        rssBytes: { state: "available", warningTrees: 1 },
        treeCount: 1,
      },
      pressure: "observed_pressure",
    });
  });

  it("fences interruption after PREPARED without starting target work", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const harness = yield* makeFakeHarness("block_after_registration");
        return yield* withManager(harness, (manager) =>
          Effect.gen(function* () {
            const fiber = yield* manager
              .spawn(request())
              .pipe(Effect.forkChild);
            yield* Deferred.await(harness.prepared);
            yield* Fiber.interrupt(fiber);
            return {
              active: yield* manager.activeCount,
              events: harness.events,
            };
          }),
        );
      }),
    );

    expect(result).toEqual({
      active: 1,
      events: ["launch", "registered"],
    });
  });

  it("terminates owned work when the manager scope closes", async () => {
    const count = await Effect.runPromise(
      Effect.gen(function* () {
        const harness = yield* makeFakeHarness();
        yield* withManager(harness, (manager) =>
          manager.spawn(request()).pipe(Effect.asVoid),
        );
        return yield* Ref.get(harness.terminations);
      }),
    );

    expect(count).toBe(1);
  });

  it("rejects an unqualified platform before invoking the adapter", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const harness = yield* makeFakeHarness();
        const failure = yield* Effect.result(
          withManager(harness, (manager) => manager.spawn(request()), {
            runtimeIdentity: { architecture: "x64", platform: "linux" },
          }),
        );
        return { calls: yield* Ref.get(harness.calls), failure };
      }),
    );

    expect(result.calls).toBe(0);
    expect(result.failure).toMatchObject({
      _tag: "Failure",
      failure: { code: "transport_failed" },
    });
  });

  it("rejects an adapter that retains competing admission authority", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const harness = yield* makeFakeHarness();
        return yield* Effect.result(
          Effect.scoped(
            makeNativeProcessResourceManager(
              { ...harness.adapter, admissionAuthority: "adapter" },
              "darwin-arm64",
              darwinRuntime,
            ),
          ).pipe(Effect.provide(hostFacts())),
        );
      }),
    );

    expect(result).toMatchObject({
      _tag: "Failure",
      failure: {
        code: "transport_failed",
        message: expect.stringContaining("does not delegate admission"),
      },
    });
  });

  it("carries owner-bound inherited attachment authorization to the adapter", async () => {
    const observed = await Effect.runPromise(
      Effect.gen(function* () {
        const harness = yield* makeFakeHarness();
        return yield* withManager(harness, (manager) =>
          Effect.gen(function* () {
            const process_ = yield* spawnAttached(manager, request());
            yield* terminateManaged(process_);
            return harness.authorizations;
          }),
        );
      }),
    );
    expect(observed).toHaveLength(1);
    expect(observed[0]?.invocationAttachment).toMatchObject({
      attachmentId: "attachment_native_manager",
    });
    expect(JSON.stringify(observed[0])).not.toContain("descriptor");
  });

  it("rejects copied and spoofed inherited attachment authorizations before launch", async () => {
    const observed = await Effect.runPromise(
      Effect.gen(function* () {
        const harness = yield* makeFakeHarness();
        return yield* withManager(harness, (manager) =>
          Effect.gen(function* () {
            const attached = request();
            const authorization = issueInvocationAttachmentLaunchAuthorization({
              attachmentId: "attachment_native_manager_copy",
              lease: { close: Effect.void, descriptor: 7 },
              owner: attached.owner,
            });
            const copied = yield* Effect.result(
              (
                manager as ProcessResourceManagerService & {
                  readonly [processResourceManagerAuthorizedSpawn]: (
                    request: ProcessResourceLaunchRequest,
                    authorization?: ProcessLaunchAuthorization,
                  ) => ReturnType<ProcessResourceManagerService["spawn"]>;
                }
              )[processResourceManagerAuthorizedSpawn](attached, {
                invocationAttachment: { ...authorization },
              }),
            );
            const spoofed = yield* Effect.result(
              (
                manager as ProcessResourceManagerService & {
                  readonly [processResourceManagerAuthorizedSpawn]: (
                    request: ProcessResourceLaunchRequest,
                    authorization?: ProcessLaunchAuthorization,
                  ) => ReturnType<ProcessResourceManagerService["spawn"]>;
                }
              )[processResourceManagerAuthorizedSpawn](
                {
                  ...attached,
                  owner: {
                    ...attached.owner,
                    commandId: "command_spoofed_owner",
                  },
                },
                { invocationAttachment: authorization },
              ),
            );
            const unregistered = yield* Effect.result(
              spawnAttached(manager, attached, "process_unregistered_parent"),
            );
            return {
              calls: yield* Ref.get(harness.calls),
              copied,
              spoofed,
              unregistered,
            };
          }),
        );
      }),
    );
    expect(observed.calls).toBe(0);
    expect(observed.copied).toMatchObject({
      _tag: "Failure",
      failure: { code: "authentication_failed" },
    });
    expect(observed.spoofed).toMatchObject({
      _tag: "Failure",
      failure: { code: "authentication_failed" },
    });
    expect(observed.unregistered).toMatchObject({
      _tag: "Failure",
      failure: { code: "authentication_failed" },
    });
  });

  it("rejects inherited attachment handles on non-Darwin native hosts", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const harness = yield* makeFakeHarness();
        const failure = yield* Effect.result(
          withManager(harness, (manager) => spawnAttached(manager, request()), {
            runtimeIdentity: { architecture: "arm64", platform: "linux" },
            targetTriple: "linux-arm64",
          }),
        );
        return { calls: yield* Ref.get(harness.calls), failure };
      }),
    );
    expect(result.calls).toBe(0);
    expect(result.failure).toMatchObject({
      _tag: "Failure",
      failure: {
        code: "transport_failed",
        message: expect.stringContaining(
          "unsupported on this native process host",
        ),
      },
    });
  });
});
