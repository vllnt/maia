import { lstat, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  Deferred,
  Effect,
  Layer,
  Logger,
  Ref,
  type Result,
  type Scope,
  Stream,
} from "effect";
import { afterEach, describe, expect, it } from "vitest";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../errors/index.js";

import {
  hasAdoption,
  hasAuthorizedSpawn,
  type ManagedInteractiveTerminalProcess,
  type ManagedProcess,
  type ManagedProcessExit,
  type ManagedTerminalAdoption,
  type ManagedTerminalControl,
  type ProcessCleanupOutcome,
  type ProcessLaunchAuthorization,
  type ProcessResourceLaunchRequest,
  processResourceManagerAdopt,
  processResourceManagerAuthorizedSpawn,
  type ProcessResourceManagerService,
  processResourcePolicy,
  TERMINAL_PATH,
} from "./contract/index.js";
import { withCodexIntegrationAuthorization } from "./integration-authorization-manager.js";
import { managedPiAuthorizationForRequest } from "./launch/index.js";
import {
  CgroupDelegation,
  HelperPlacement,
  type HelperPlacementState,
  LandlockAbi,
  type NativeProcessHostAdapterService,
  type NativeProcessHostAdoption,
  type NativeProcessHostObservedSnapshot,
  type NativeProcessHostProcess,
} from "./native-host/index.js";
import {
  PROCESS_HOST_LEASE_TOKEN_BYTES,
  PROCESS_HOST_NONCE_BYTES,
  processHostCapabilityBit,
} from "./native-host/protocol/index.js";
import {
  KeepTerminals,
  makeNativeProcessResourceManager,
} from "./native-manager.js";
import { codexAuthorizationHooks } from "./testing/codex-authorization.js";
import { managedPiLaunch } from "./testing/managed-pi-launch.js";
import {
  baseRequest,
  fakeHealth,
  fakeManaged,
} from "./testing/manager-stub.js";
import {
  piRpcAuthorization,
  piRpcRequest,
} from "./testing/pi-rpc-authorization.js";

type NativeProcessHostLaunch = Parameters<
  NativeProcessHostAdapterService["launch"]
>[0];

type NativeProcessHostLeaseHandle = NonNullable<
  NativeProcessHostProcess["lease"]
>;

type AdoptionMode =
  "accept" | "refuse_after_registration" | "refuse_before_registration";

type TerminalFacts = {
  readonly kept: Ref.Ref<number>;
  readonly terminations: Ref.Ref<number>;
};

type Harness = {
  readonly adapter: NativeProcessHostAdapterService;
  readonly adoptions: NativeProcessHostAdoption[];
  readonly facts: TerminalFacts;
  readonly launches: NativeProcessHostLaunch[];
  readonly mode: { current: AdoptionMode };
};

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { force: true, recursive: true })),
  );
});

const noSignal: null = JSON.parse("null");

const unobserved: readonly NativeProcessHostObservedSnapshot[] = [];

const cleanOutcome: ProcessCleanupOutcome = {
  proof: "cooperative_group_complete",
  state: "clean",
};

const terminalCapability = processHostCapabilityBit.targetWallTimeLimit;

const launchNonce = new Uint8Array(PROCESS_HOST_NONCE_BYTES).fill(7);

/** The output bytes the fake helper says it had sent to earlier Nodes. */
const earlierHelperOutputBytes = 4213n;
const helperFirstFrameIndex = 17n;

const refused = (): NodeRuntimeError =>
  makeNodeRuntimeError(
    "transport_failed",
    "The fake native host refused the adoption.",
  );

const unusedTerminalControl: ManagedTerminalControl = {
  close: () => Effect.die("unused"),
  resize: () => Effect.die("unused"),
  signal: () => Effect.die("unused"),
  write: () => Effect.die("unused"),
};

const fakeTerminal = Effect.fnUntraced(function* (input: {
  readonly facts: TerminalFacts;
  readonly lease?: NativeProcessHostLeaseHandle;
  readonly treeId: string;
}): Effect.fn.Return<NativeProcessHostProcess> {
  const cleanup = yield* Deferred.make<
    ProcessCleanupOutcome,
    NodeRuntimeError
  >();
  const exit = yield* Deferred.make<ManagedProcessExit, NodeRuntimeError>();
  return {
    capabilityBitmap: terminalCapability,
    cleanup: Deferred.await(cleanup),
    exit: Deferred.await(exit),
    latestSnapshot: Effect.succeed(unobserved.at(0)),
    ...(input.lease === undefined ? {} : { lease: input.lease }),
    recentSnapshots: Effect.succeed([]),
    samplingDiagnostics: Effect.succeed({
      observedAtMilliseconds: [],
      retainedSampleCount: 0,
      sampleCount: 0,
    }),
    standardError: Stream.empty,
    standardOutput: Stream.empty,
    terminalControl: unusedTerminalControl,
    terminate: Ref.update(input.facts.terminations, (count) => count + 1).pipe(
      Effect.andThen(
        Effect.all(
          [
            Deferred.succeed(cleanup, cleanOutcome),
            Deferred.succeed(exit, {
              code: 0,
              signal: noSignal,
              state: "exited",
            }),
          ],
          { discard: true },
        ),
      ),
      Effect.as(cleanOutcome),
    ),
    treeId: input.treeId,
  };
});

const makeHarness = Effect.fnUntraced(function* (): Effect.fn.Return<Harness> {
  const facts: TerminalFacts = {
    kept: yield* Ref.make(0),
    terminations: yield* Ref.make(0),
  };
  const adoptions: NativeProcessHostAdoption[] = [];
  const launches: NativeProcessHostLaunch[] = [];
  const mode: { current: AdoptionMode } = { current: "accept" };
  const adapter: NativeProcessHostAdapterService = {
    admissionAuthority: "process_resource_manager",
    adopt: (adoption) =>
      Effect.gen(function* () {
        adoptions.push(adoption);
        if (mode.current === "refuse_before_registration") {
          return yield* Effect.fail(refused());
        }
        const registration = yield* adoption.registerPrepared(
          adoption.prepared,
        );
        if (mode.current === "refuse_after_registration") {
          return yield* Effect.fail(refused());
        }
        return {
          ...(yield* fakeTerminal({
            facts,
            lease: {
              keep: Ref.update(facts.kept, (count) => count + 1),
              nonce: adoption.nonce,
            },
            treeId: registration.treeId,
          })),
          earlierOutputBytes: earlierHelperOutputBytes,
          firstFrameIndex: helperFirstFrameIndex,
        };
      }),
    launch: (launch) =>
      Effect.gen(function* () {
        launches.push(launch);
        const registration = yield* launch.registerPrepared({
          capabilityBitmap: terminalCapability,
          selectedTier: launch.request.selectedTier,
          targetTriple: launch.targetTriple,
        });
        return yield* fakeTerminal({
          facts,
          ...(launch.lease === undefined
            ? {}
            : {
                lease: {
                  keep: Ref.update(facts.kept, (count) => count + 1),
                  nonce: launchNonce,
                },
              }),
          treeId: registration.treeId,
        });
      }),
  };
  return { adapter, adoptions, facts, launches, mode };
});

const hostFacts = Layer.mergeAll(
  Layer.succeed(
    CgroupDelegation,
    CgroupDelegation.of({ state: Effect.succeed("delegated") }),
  ),
  Layer.succeed(
    LandlockAbi,
    LandlockAbi.of({ state: Effect.succeed("scoped") }),
  ),
);

const withManager = <TValue, TError>(
  harness: Harness,
  keepTerminals: boolean,
  use: (
    manager: ProcessResourceManagerService,
  ) => Effect.Effect<TValue, TError, Scope.Scope>,
) =>
  Effect.scoped(
    makeNativeProcessResourceManager(harness.adapter, "linux-x64", {
      architecture: "x64",
      platform: "linux",
    }).pipe(Effect.flatMap(use)),
  ).pipe(
    Effect.provideService(KeepTerminals, keepTerminals),
    Effect.provide(hostFacts),
  );

const terminalRequest = async (
  nativeOperationSequence = 1,
): Promise<ProcessResourceLaunchRequest> => {
  const created = await mkdtemp(join(tmpdir(), "maia-adopt-"));
  roots.push(created);
  const root = await realpath(created);
  const metadata = await lstat(root, { bigint: true });
  return {
    arguments_: ["-l"],
    environment: {
      ["COLORTERM"]: "truecolor",
      ["HOME"]: "/home/maia",
      ["LANG"]: "C",
      ["LOGNAME"]: "maia",
      ["MAIA_TERMINAL_PANE"]: "1",
      ["PATH"]: TERMINAL_PATH,
      ["SHELL"]: "/bin/bash",
      ["TERM"]: "xterm-256color",
      ["USER"]: "maia",
    },
    executable: "/bin/bash",
    interactiveTerminal: {
      columns: 80,
      generation: 1,
      nativeOperationSequence,
      rows: 24,
      terminalId: "terminal_adopt",
    },
    limits: {
      maximumCpuTimeMilliseconds: 60_000,
      maximumMemoryBytes: 512 * 1024 * 1024,
      maximumProcessCount: 8,
      maximumWallTimeMilliseconds: 120_000,
    },
    owner: {
      commandId: "command_adopt",
      kind: "interactive-terminal",
      terminalId: "terminal_adopt",
      workspaceId: "workspace_adopt",
    },
    repositoryAuthority: {
      gitCommonDevice: metadata.dev.toString(),
      gitCommonDirectory: root,
      gitCommonInode: metadata.ino.toString(),
      rootDevice: metadata.dev.toString(),
      rootInode: metadata.ino.toString(),
      rootPath: root,
    },
    standardInput: "pipe",
    streamLimits: {
      maximumDataChunkBytes: 16 * 1024,
      maximumPendingInputBytes: 64 * 1024,
      maximumPendingOutputBytes: 256 * 1024,
    },
    workingDirectory: root,
  };
};

const gitRequest = (): ProcessResourceLaunchRequest => ({
  arguments_: ["status"],
  environment: { ["LANG"]: "C" },
  executable: "/usr/bin/git",
  limits: {
    maximumCpuTimeMilliseconds: 60_000,
    maximumMemoryBytes: 512 * 1024 * 1024,
    maximumProcessCount: 8,
    maximumWallTimeMilliseconds: 120_000,
  },
  owner: { commandId: "command_adopt_git", kind: "git-inspection" },
  standardInput: "ignore",
  streamLimits: {
    maximumDataChunkBytes: 16 * 1024,
    maximumPendingInputBytes: 64 * 1024,
    maximumPendingOutputBytes: 256 * 1024,
  },
  workingDirectory: "/tmp",
});

const requireTerminal = (
  process_: ManagedProcess,
): ManagedInteractiveTerminalProcess => {
  if (process_.control !== "interactive-terminal") {
    throw new Error("A Terminal process was expected.");
  }
  return process_;
};

/**
 * Launches one Terminal on a manager and returns what a later Node needs. With
 * `keep`, the Terminal's holder leaves the tree to its helper before the
 * manager closes.
 */
const launchLeased = (
  harness: Harness,
  request: ProcessResourceLaunchRequest,
  keep = false,
) =>
  withManager(harness, true, (manager) =>
    manager.spawn(request).pipe(
      Effect.map(requireTerminal),
      Effect.flatMap(({ lease }) =>
        lease === undefined
          ? Effect.fail(refused())
          : (keep ? lease.keep : Effect.void).pipe(Effect.as(lease.adoption)),
      ),
    ),
  );

const adoptOn = (
  manager: ProcessResourceManagerService,
  input: {
    readonly adoption: ManagedTerminalAdoption;
    readonly request: ProcessResourceLaunchRequest;
  },
) =>
  hasAdoption(manager)
    ? manager[processResourceManagerAdopt](input)
    : Effect.die("The manager does not adopt.");

/** Adopts a launched Terminal on a second manager whose helper answers as `mode` says. */
const refusedAdoption = async (mode: AdoptionMode) => {
  const launchRequest = await terminalRequest();
  const adoptRequest = await terminalRequest(3);
  return Effect.runPromise(
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const adoption = yield* launchLeased(harness, launchRequest);
      harness.mode.current = mode;
      return yield* withManager(harness, true, (manager) =>
        Effect.gen(function* () {
          const result = yield* Effect.result(
            adoptOn(manager, { adoption, request: adoptRequest }),
          );
          const health = yield* manager.health;
          return {
            active: yield* manager.activeCount,
            admitted: health.admission.usedTrees,
            failure: result._tag,
            fenced: health.fencedTrees,
          };
        }),
      );
    }),
  );
};

describe("native ProcessResourceManager Terminal adoption", () => {
  it("launches a Terminal under a lease and exposes what a later Node needs", async () => {
    const request = await terminalRequest();
    const outcome = await Effect.runPromise(
      Effect.gen(function* () {
        const harness = yield* makeHarness();
        const adoption = yield* launchLeased(harness, request);
        return { adoption, harness };
      }),
    );
    const launched = outcome.harness.launches.at(0);
    expect(outcome.harness.launches).toHaveLength(1);
    expect(launched?.lease?.milliseconds).toBe(
      processResourcePolicy.helperLeaseDefaultMilliseconds,
    );
    expect(launched?.lease?.token).toHaveLength(PROCESS_HOST_LEASE_TOKEN_BYTES);
    expect(outcome.adoption).toEqual({
      capabilityBitmap: terminalCapability,
      nonce: launchNonce,
      selectedTier: "local_user_interactive_terminal",
      targetTriple: "linux-x64",
      token: launched?.lease?.token,
    });
  });

  it("asks for no lease when keeping Terminals is off, and ends the Terminal with its manager", async () => {
    const request = await terminalRequest();
    const harness = await Effect.runPromise(
      Effect.gen(function* () {
        const harness = yield* makeHarness();
        yield* withManager(harness, false, (manager) =>
          manager.spawn(request).pipe(
            Effect.map((process_) => requireTerminal(process_)),
            Effect.tap((terminal) =>
              Effect.sync(() => {
                expect(terminal.lease).toBeUndefined();
              }),
            ),
          ),
        );
        return harness;
      }),
    );
    expect(harness.launches.at(0)?.lease).toBeUndefined();
    expect(await Effect.runPromise(Ref.get(harness.facts.terminations))).toBe(
      1,
    );
  });

  it("ends a leased Terminal its holder did not keep when its manager closes", async () => {
    const request = await terminalRequest();
    const harness = await Effect.runPromise(
      Effect.gen(function* () {
        const harness = yield* makeHarness();
        yield* launchLeased(harness, request);
        return harness;
      }),
    );
    expect(await Effect.runPromise(Ref.get(harness.facts.terminations))).toBe(
      1,
    );
    expect(await Effect.runPromise(Ref.get(harness.facts.kept))).toBe(0);
  });

  it("leaves a kept Terminal to its helper when its manager closes", async () => {
    const request = await terminalRequest();
    const harness = await Effect.runPromise(
      Effect.gen(function* () {
        const harness = yield* makeHarness();
        yield* launchLeased(harness, request, true);
        return harness;
      }),
    );
    expect(await Effect.runPromise(Ref.get(harness.facts.terminations))).toBe(
      0,
    );
    expect(await Effect.runPromise(Ref.get(harness.facts.kept))).toBe(1);
  });

  it("adopts a recorded Terminal with the answers it recorded", async () => {
    const launchRequest = await terminalRequest();
    const adoptRequest = await terminalRequest(7);
    const outcome = await Effect.runPromise(
      Effect.gen(function* () {
        const harness = yield* makeHarness();
        const adoption = yield* launchLeased(harness, launchRequest, true);
        const adopted = yield* withManager(harness, true, (manager) =>
          Effect.gen(function* () {
            const terminal = yield* adoptOn(manager, {
              adoption,
              request: adoptRequest,
            });
            const { control, earlierOutputBytes, firstFrameIndex, lease } =
              terminal;
            if (lease === undefined) return yield* Effect.fail(refused());
            const keptBefore = yield* Ref.get(harness.facts.kept);
            yield* lease.keep;
            return {
              active: yield* manager.activeCount,
              adoption: lease.adoption,
              control,
              earlierOutputBytes,
              firstFrameIndex,
              kept: (yield* Ref.get(harness.facts.kept)) - keptBefore,
            };
          }),
        );
        return { adopted, adoption, harness };
      }),
    );
    expect(outcome.adopted.active).toBe(1);
    expect(outcome.adopted.control).toBe("interactive-terminal");
    expect(outcome.adopted.earlierOutputBytes).toBe(earlierHelperOutputBytes);
    expect(outcome.adopted.firstFrameIndex).toBe(helperFirstFrameIndex);
    expect(outcome.adopted.kept).toBe(1);
    expect(outcome.adopted.adoption).toEqual(outcome.adoption);
    const taken = outcome.harness.adoptions.at(0);
    expect(taken?.nonce).toEqual(launchNonce);
    expect(taken?.token).toEqual(outcome.adoption.token);
    expect(taken?.prepared).toEqual({
      capabilityBitmap: terminalCapability,
      selectedTier: "local_user_interactive_terminal",
      targetTriple: "linux-x64",
    });
    expect(taken?.request.interactiveTerminal?.nativeOperationSequence).toBe(7);
    expect(
      await Effect.runPromise(Ref.get(outcome.harness.facts.terminations)),
    ).toBe(0);
  });

  it("ends an adopted Terminal its holder did not keep when its manager closes", async () => {
    const launchRequest = await terminalRequest();
    const adoptRequest = await terminalRequest(4);
    const terminations = await Effect.runPromise(
      Effect.gen(function* () {
        const harness = yield* makeHarness();
        const adoption = yield* launchLeased(harness, launchRequest, true);
        yield* withManager(harness, true, (manager) =>
          adoptOn(manager, { adoption, request: adoptRequest }),
        );
        return yield* Ref.get(harness.facts.terminations);
      }),
    );
    expect(terminations).toBe(1);
  });

  it("registers nothing and releases its admission when the helper refuses the adoption", async () => {
    expect(await refusedAdoption("refuse_before_registration")).toEqual({
      active: 0,
      admitted: 0,
      failure: "Failure",
      fenced: 0,
    });
  });

  it("fences the tree when the adoption fails after it registered", async () => {
    expect(await refusedAdoption("refuse_after_registration")).toEqual({
      active: 1,
      admitted: 1,
      failure: "Failure",
      fenced: 1,
    });
  });

  it("refuses an adoption that is not a Terminal of this target", async () => {
    const launchRequest = await terminalRequest();
    const adoptRequest = await terminalRequest(2);
    const refusals = await Effect.runPromise(
      Effect.gen(function* () {
        const harness = yield* makeHarness();
        const adoption = yield* launchLeased(harness, launchRequest);
        const attempts: readonly {
          readonly adoption: ManagedTerminalAdoption;
          readonly request: ProcessResourceLaunchRequest;
        }[] = [
          {
            adoption: { ...adoption, targetTriple: "linux-arm64" },
            request: adoptRequest,
          },
          {
            adoption: { ...adoption, selectedTier: "hard_containment" },
            request: adoptRequest,
          },
          {
            adoption,
            request: { ...adoptRequest, executable: "/bin/unlisted-shell" },
          },
          { adoption, request: gitRequest() },
        ];
        const results = yield* withManager(harness, true, (manager) =>
          Effect.forEach(attempts, (attempt) =>
            Effect.result(adoptOn(manager, attempt)),
          ),
        );
        return { adopted: harness.adoptions.length, results };
      }),
    );
    expect(refusals.results.map((result) => result._tag)).toEqual([
      "Failure",
      "Failure",
      "Failure",
      "Failure",
    ]);
    expect(refusals.adopted).toBe(0);
  });
});

const placed: HelperPlacementState = {
  cgroup: "/app.slice/maia-helpers-main.service/holder",
  state: "placed",
};

/**
 * Launches one Terminal, or the given request, on a manager whose placement
 * answers `state`, and returns what the launch asked of its helper and the
 * lines the manager logged.
 */
const launchWithPlacement = async (input: {
  /** The fake host admits a Terminal alone, so a launch of another owner ends refused after the host saw it. */
  readonly hostRefuses?: boolean;
  readonly keepTerminals: boolean;
  readonly request?: ProcessResourceLaunchRequest;
  readonly state: HelperPlacementState;
}) => {
  const request = input.request ?? (await terminalRequest());
  const lines: string[] = [];
  const logger = Logger.make(({ message }) => {
    lines.push(String(message));
  });
  const harness = await Effect.runPromise(
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      yield* withManager(harness, input.keepTerminals, (manager) =>
        input.hostRefuses === true
          ? Effect.ignore(manager.spawn(request))
          : Effect.asVoid(manager.spawn(request)),
      ).pipe(
        Effect.provideService(HelperPlacement, Effect.succeed(input.state)),
        Effect.provide(Logger.layer([logger])),
      );
      return harness;
    }),
  );
  return { launch: harness.launches.at(0), lines };
};

describe("native ProcessResourceManager Terminal placement", () => {
  it("launches a Terminal under a lease, placed in the helper unit, where its helper can live there", async () => {
    const { launch, lines } = await launchWithPlacement({
      keepTerminals: false,
      state: placed,
    });
    expect({
      lease: launch?.lease?.milliseconds,
      placement: launch?.placement,
    }).toEqual({
      lease: processResourcePolicy.helperLeaseDefaultMilliseconds,
      placement: placed.cgroup,
    });
    expect(lines).toEqual([]);
  });

  it("launches a Terminal without a lease or a placement, and says why once, where its helper cannot live in the helper unit", async () => {
    const reasons = [
      "not_two_unit_layout",
      "helper_unit_absent",
      "helper_unit_not_delegated",
    ] as const;
    const outcomes = await Promise.all(
      reasons.map((reason) =>
        launchWithPlacement({
          keepTerminals: false,
          state: { reason, state: "unavailable" },
        }),
      ),
    );
    expect(
      outcomes.map(({ launch, lines }) => ({
        lease: launch?.lease,
        lines: lines.length,
        placement: launch?.placement,
      })),
    ).toEqual(
      reasons.map(() => ({ lease: undefined, lines: 1, placement: undefined })),
    );
    expect(
      outcomes.map(({ lines }, index) =>
        lines.every((line) => line.includes(reasons[index] ?? "")),
      ),
    ).toEqual([true, true, true]);
  });

  it("forces a lease, and asks for no placement, where a test turns keeping on", async () => {
    const { launch, lines } = await launchWithPlacement({
      keepTerminals: true,
      state: { reason: "not_two_unit_layout", state: "unavailable" },
    });
    expect({
      lease: launch?.lease !== undefined,
      placement: launch?.placement,
    }).toEqual({ lease: true, placement: undefined });
    expect(lines).toEqual([]);
  });

  it("places nothing but a Terminal's helper in the helper unit", async () => {
    const { launch, lines } = await launchWithPlacement({
      hostRefuses: true,
      keepTerminals: false,
      request: gitRequest(),
      state: placed,
    });
    expect({
      launched: launch !== undefined,
      lease: launch?.lease,
      lines,
      placement: launch?.placement,
    }).toEqual({
      launched: true,
      lease: undefined,
      lines: [],
      placement: undefined,
    });
  });
});

type AuthorizedCall = {
  readonly authorization?: ProcessLaunchAuthorization;
  readonly request: ProcessResourceLaunchRequest;
};

/** What the native manager says when its own artifact check refuses a launch. */
const nativeRefusal = "The native check refuses this managed Pi launch.";

/**
 * The wrapper a Linux release Node puts over its native manager, over a base
 * whose authorized spawn runs the native manager's own managed Pi check.
 */
const wrappedManager = Effect.fn("ManagedPiWrapperTest.wrap")(function* () {
  const root = yield* Effect.promise(() =>
    mkdtemp(join(tmpdir(), "maia-managed-pi-wrapper-")),
  );
  roots.push(root);
  const calls = yield* Ref.make<readonly AuthorizedCall[]>([]);
  const manager: ProcessResourceManagerService & {
    readonly [processResourceManagerAuthorizedSpawn]: (
      request: ProcessResourceLaunchRequest,
      authorization?: ProcessLaunchAuthorization,
    ) => ReturnType<ProcessResourceManagerService["spawn"]>;
  } = {
    activeCount: Effect.succeed(0),
    health: Effect.succeed(fakeHealth()),
    [processResourceManagerAuthorizedSpawn]: (request, authorization) =>
      Ref.update(calls, (current) => [
        ...current,
        { authorization, request },
      ]).pipe(
        Effect.andThen(
          request.owner.kind === "pi-managed-session" &&
            managedPiAuthorizationForRequest(request, authorization) ===
              undefined
            ? Effect.fail(
                makeNodeRuntimeError("transport_failed", nativeRefusal),
              )
            : Effect.succeed(fakeManaged()),
        ),
      ),
    refresh: Effect.void,
    spawn: () => Effect.succeed(fakeManaged()),
  };
  const wrapped = yield* withCodexIntegrationAuthorization({
    databasePath: join(root, "node.sqlite"),
    enabled: true,
    manager,
  });
  if (!hasAuthorizedSpawn(wrapped))
    throw new Error("expected the wrapper to keep the authorized spawn");
  return { calls, spawn: wrapped[processResourceManagerAuthorizedSpawn] };
});

const outcomeOf = (
  result: Result.Result<unknown, { readonly message: string }>,
): string => (result._tag === "Failure" ? result.failure.message : "launched");

describe("a managed Pi launch through the vendor authorization wrapper", () => {
  it("reaches the native manager with its own authorization alone, whose artifact check still decides", async () => {
    const managed = managedPiLaunch(baseRequest());
    const observed = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const { calls, spawn } = yield* wrappedManager();
          const launched = yield* Effect.result(
            spawn(managed.launchRequest, { managedPi: managed }),
          );
          const otherEntry = yield* Effect.result(
            spawn(managed.launchRequest, {
              managedPi: {
                ...managed,
                artifact: {
                  ...managed.artifact,
                  entryPath: `${managed.artifact.entryPath}.other`,
                },
              },
            }),
          );
          return {
            calls: yield* Ref.get(calls),
            outcomes: [launched, otherEntry].map(outcomeOf),
          };
        }),
      ),
    );

    expect(observed.outcomes).toEqual(["launched", nativeRefusal]);
    expect(observed.calls.map(({ authorization }) => authorization)).toEqual([
      { managedPi: managed },
      {
        managedPi: expect.objectContaining({
          launchRequest: managed.launchRequest,
        }),
      },
    ]);
  });

  it("refuses another owner, a missing authorization and mixed authority before the native manager, and keeps the Pi RPC path", async () => {
    const managed = managedPiLaunch(baseRequest());
    const piRpc = piRpcRequest(baseRequest());
    const observed = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const { calls, spawn } = yield* wrappedManager();
          const attempts = [
            spawn(
              { ...managed.launchRequest, owner: baseRequest().owner },
              { managedPi: managed },
            ),
            spawn(managed.launchRequest),
            spawn(managed.launchRequest, {
              managedPi: managed,
              piRpc: piRpcAuthorization(piRpc),
            }),
            spawn(managed.launchRequest, {
              codex: codexAuthorizationHooks(),
              managedPi: managed,
            }),
            spawn(managed.launchRequest, {
              managedPi: managed,
              skills: {} as NonNullable<ProcessLaunchAuthorization["skills"]>,
            }),
            spawn(piRpc, { piRpc: piRpcAuthorization(piRpc) }),
          ];
          const outcomes = yield* Effect.forEach(attempts, (attempt) =>
            Effect.result(attempt).pipe(Effect.map(outcomeOf)),
          );
          return { calls: yield* Ref.get(calls), outcomes };
        }),
      ),
    );

    expect(observed.outcomes).toEqual([
      ...Array.from(
        { length: 5 },
        () => "The process consumer is not source-enabled.",
      ),
      "launched",
    ]);
    expect(observed.calls.map(({ request }) => request.owner.kind)).toEqual([
      "pi-rpc-probe",
    ]);
  });
});
