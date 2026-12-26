import { execFileSync } from "node:child_process";
import { lstat, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import {
  Deferred,
  Effect,
  Exit,
  Fiber,
  FiberSet,
  Layer,
  Option,
  Ref,
  type Scope,
  Semaphore,
  Stream,
} from "effect";
import { describe, expect, it } from "vitest";

import { RepositoryInspector } from "../../../project-workspace/repository/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";
import type { ResolvedProfilePaths } from "../../../runtime/index.js";
import type {
  ManagedInteractiveTerminalProcess,
  ManagedProcessExit,
  ManagedProcessResourceSnapshot,
  ManagedProcessSnapshot,
  ProcessCleanupOutcome,
  ProcessResourceLaunchRequest,
  ProcessResourceManagerService,
} from "../../../runtime/process/resource/contract/index.js";
import { TERMINAL_PATH } from "../../../runtime/process/resource/contract/index.js";
import {
  makeNativeProcessResourceManager,
  ProcessResourceManager,
  unavailableProcessResourceManagerHealth,
} from "../../../runtime/process/resource/index.js";
import {
  CgroupDelegation,
  LandlockAbi,
  nativeHostCapability,
  type NativeProcessHostAdapterService,
  type NativeProcessHostProcess,
} from "../../../runtime/process/resource/native-host/index.js";
import { processHostCapabilityBit } from "../../../runtime/process/resource/native-host/protocol/index.js";
import {
  NodeDatabase,
  type NodeDatabaseResource,
} from "../../../storage/database/index.js";
import { configureDatabase } from "../../../storage/schema/index.js";
import { seedSessionTestProject } from "../../../testing/database/index.js";
import { keptTerminalAdoption } from "../../../testing/processes/index.js";
import { lostHelperTerminalProcess } from "../../../testing/terminal-process.js";
import {
  keptTerminalDirectory,
  makeKeptTerminalRecords,
} from "../../kept/index.js";
import { liveTerminalCommandRequestDigest } from "../../storage/commands/index.js";
import { makeLiveTerminalOutput } from "../output/index.js";
import type {
  ActiveTerminal,
  LiveTerminalRuntimeState,
} from "../runtime-state/index.js";
import { superviseLiveTerminalProcess } from "../supervision/index.js";

import { liveTerminalLaunchInternals } from "./launch.js";
import { performLiveTerminalNative } from "./native-control.js";

const recordedAt = "2026-08-12T07:30:00.000Z";
const repositoryRoot = resolve(import.meta.dirname, "../../../../../..");
const nullValue: null = JSON.parse("null");
const cleanExit: ManagedProcessExit = {
  code: 0,
  signal: nullValue,
  state: "exited",
};
const capability = nativeHostCapability(
  0n,
  "local_user_interactive_terminal",
  "darwin-arm64",
);
const unavailableResource = {
  reason: "not_exposed",
  semantic: "test fixture metric",
  state: "unavailable",
} as const;
const resources: ManagedProcessResourceSnapshot = {
  cpuTimeMilliseconds: unavailableResource,
  fileDescriptorCount: unavailableResource,
  ioReadBytes: unavailableResource,
  ioWriteBytes: unavailableResource,
  memoryBytes: unavailableResource,
  observedPeakRssBytes: unavailableResource,
  processCount: unavailableResource,
  rssBytes: unavailableResource,
  wallTimeMilliseconds: unavailableResource,
};

const profilePaths = (root: string): ResolvedProfilePaths => ({
  connectionDescriptorPath: join(root, "connection.json"),
  credentialPath: join(root, "auth.token"),
  databasePath: join(root, "maia.sqlite"),
  endpointAddress: join(root, "node.sock"),
  lockPath: join(root, "instance.lock"),
  observabilityPath: join(root, "events.ndjson"),
  profile: "test",
  runtimeDirectory: root,
  stateDirectory: root,
  transport: "unix",
});

const seedWorkspace = async (paths: ResolvedProfilePaths): Promise<void> => {
  const root = await realpath(repositoryRoot);
  // In a linked worktree `.git` is a file, so ask Git for the common directory.
  const gitCommonDirectory = await realpath(
    execFileSync(
      "git",
      ["rev-parse", "--path-format=absolute", "--git-common-dir"],
      { cwd: root, encoding: "utf8" },
    ).trim(),
  );
  const [rootMetadata, gitMetadata] = await Promise.all([
    lstat(root, { bigint: true }),
    lstat(gitCommonDirectory, { bigint: true }),
  ]);
  const database = new DatabaseSync(paths.databasePath);
  configureDatabase(database);
  seedSessionTestProject(database, "project_launch", {
    name: "Launch",
    recordedAt,
  });
  database
    .prepare(
      `INSERT INTO repositories(
        repository_id, project_id, name, location_id, root_path,
        root_path_key, root_device, root_inode, git_common_directory,
        git_common_directory_key, git_common_device, git_common_inode,
        vcs, revision, created_at, updated_at
      ) VALUES (
        'repository_launch', 'project_launch', 'Launch',
        'location_repository_launch', ?, ?, ?, ?, ?, ?, ?, ?,
        'git', 1, ?, ?
      )`,
    )
    .run(
      root,
      root,
      String(rootMetadata.dev),
      String(rootMetadata.ino),
      gitCommonDirectory,
      gitCommonDirectory,
      String(gitMetadata.dev),
      String(gitMetadata.ino),
      recordedAt,
      recordedAt,
    );
  database
    .prepare(
      `INSERT INTO workspaces(
        workspace_id, project_id, name, kind, state, revision,
        created_at, updated_at
      ) VALUES (
        'workspace_launch', 'project_launch', 'main', 'local-main',
        'ready', 1, ?, ?
      )`,
    )
    .run(recordedAt, recordedAt);
  database
    .prepare(
      `INSERT INTO workspace_checkouts(
        checkout_id, workspace_id, repository_id, role, location_id, path,
        path_key, checkout_mode, branch, base_revision, head_revision, dirty,
        ownership_kind, cleanup_policy, state, revision, created_at, updated_at
      ) VALUES (
        'checkout_launch', 'workspace_launch', 'repository_launch', 'primary',
        'location_checkout_launch', ?, ?, 'canonical', 'main', 'unborn',
        'unborn', 0, 'canonical', 'never', 'ready', 1, ?, ?
      )`,
    )
    .run(root, root, recordedAt, recordedAt);
  database.close();
};

const parameters = {
  columns: 80,
  commandId: "command_launch_create",
  expectedRevision: "0",
  mode: "interactive",
  rows: 24,
  workspaceId: "workspace_launch",
} as const;

const environment = () =>
  Effect.succeed({
    ["COLORTERM"]: "truecolor",
    ["HOME"]: "/tmp",
    ["LANG"]: "C",
    ["LOGNAME"]: "test",
    ["MAIA_TERMINAL_PANE"]: "1",
    ["PATH"]: TERMINAL_PATH,
    ["SHELL"]: "/bin/zsh",
    ["TERM"]: "xterm-256color",
    ["USER"]: "test",
  } satisfies Readonly<NodeJS.ProcessEnv>);

type ProcessHarness = {
  readonly active: Ref.Ref<number>;
  readonly closeCalls: Ref.Ref<number>;
  readonly manager: ProcessResourceManagerService;
  readonly process: ManagedInteractiveTerminalProcess;
  readonly requests: Ref.Ref<readonly ProcessResourceLaunchRequest[]>;
  readonly spawnCalls: Ref.Ref<number>;
};

const makeProcessHarness = Effect.fn("LiveTerminalTest.makeProcessHarness")(
  function* (): Effect.fn.Return<ProcessHarness> {
    const active = yield* Ref.make(0);
    const closed = yield* Ref.make(false);
    const closeCalls = yield* Ref.make(0);
    const exit = yield* Deferred.make<ManagedProcessExit, NodeRuntimeError>();
    const spawnCalls = yield* Ref.make(0);
    const requests = yield* Ref.make<readonly ProcessResourceLaunchRequest[]>(
      [],
    );
    const snapshot = Effect.gen(function* (): Generator<
      Effect.Effect<boolean>,
      ManagedProcessSnapshot,
      boolean
    > {
      const isClosed = yield* Ref.get(closed);
      return {
        capability,
        cleanup: isClosed
          ? { reason: "manual", state: "terminated" }
          : { state: "active" },
        exit: isClosed ? cleanExit : { state: "running" },
        host: resources,
        observedAt: recordedAt,
        target: resources,
        treeId: "tree_launch_test",
      };
    });
    const close = Effect.fn("LiveTerminalTest.close")(function* (identity: {
      readonly generation: number;
      readonly nativeOperationSequence: number;
      readonly terminalId: string;
    }) {
      yield* Ref.update(closeCalls, (count) => count + 1);
      const first = yield* Ref.modify(closed, (value) => [!value, true]);
      if (first) {
        yield* Ref.update(active, (count) => Math.max(0, count - 1));
        yield* Deferred.succeed(exit, cleanExit);
      }
      return {
        ...identity,
        cleanup: {
          proof: "cooperative_known_descendants_absent",
          state: "clean",
        },
        operation: "close",
      } as const;
    });
    const unsupported = () =>
      Effect.fail(
        makeNodeRuntimeError(
          "command_not_implemented",
          "The test control operation is unavailable.",
        ),
      );
    const process: ManagedInteractiveTerminalProcess = {
      capability,
      cleanup: Deferred.await(exit).pipe(
        Effect.as({
          proof: "cooperative_known_descendants_absent",
          state: "clean",
        } as const),
      ),
      control: "interactive-terminal",
      exit: Deferred.await(exit),
      latestSnapshot: snapshot,
      recentSnapshots: Effect.succeed([]),
      samplingDiagnostics: Effect.succeed({
        host: {
          cpuTimeMilliseconds: unavailableResource,
          fileDescriptorCount: unavailableResource,
          observedPeakRssBytes: unavailableResource,
        },
        observedAtMilliseconds: [],
        retainedSampleCount: 0,
        sampleCount: 0,
      }),
      standardError: Stream.empty,
      standardOutput: Stream.empty,
      terminalControl: {
        close,
        resize: unsupported,
        signal: unsupported,
        write: unsupported,
      },
      treeId: "tree_launch_test",
    };
    const manager: ProcessResourceManagerService = {
      activeCount: Ref.get(active),
      health: Effect.succeed(unavailableProcessResourceManagerHealth),
      refresh: Effect.void,
      spawn: (request) =>
        Ref.update(spawnCalls, (count) => count + 1).pipe(
          Effect.andThen(Ref.update(requests, (all) => [...all, request])),
          Effect.andThen(Ref.set(active, 1)),
          Effect.as(process),
        ),
    };
    return { active, closeCalls, manager, process, requests, spawnCalls };
  },
);

type NativeHostEnding = {
  readonly cleanup: Deferred.Deferred<ProcessCleanupOutcome, NodeRuntimeError>;
  readonly exit: Deferred.Deferred<ManagedProcessExit, NodeRuntimeError>;
};

type NativeManagerHarness = {
  readonly closeCalls: Ref.Ref<number>;
  readonly endings: NativeHostEnding[];
  readonly genericTerminateCalls: Ref.Ref<number>;
  readonly manager: ProcessResourceManagerService;
  readonly processes: NativeProcessHostProcess[];
  readonly selectedTiers: string[];
  readonly spawnCalls: Ref.Ref<number>;
};

const nativeRuntimes = {
  ["darwin-arm64"]: { architecture: "arm64", platform: "darwin" },
  ["linux-x64"]: { architecture: "x64", platform: "linux" },
} as const;

const makeNativeManagerHarness = Effect.fn(
  "LiveTerminalTest.makeNativeManagerHarness",
)(function* (
  targetTriple: keyof typeof nativeRuntimes = "darwin-arm64",
): Effect.fn.Return<NativeManagerHarness, NodeRuntimeError, Scope.Scope> {
  const closeCalls = yield* Ref.make(0);
  const endings: NativeHostEnding[] = [];
  const genericTerminateCalls = yield* Ref.make(0);
  const processes: NativeProcessHostProcess[] = [];
  const selectedTiers: string[] = [];
  const spawnCalls = yield* Ref.make(0);
  const adapter: NativeProcessHostAdapterService = {
    admissionAuthority: "process_resource_manager",
    adopt: () => Effect.die("This stand-in helper never adopts."),
    launch: (launch) =>
      Effect.gen(function* () {
        yield* Ref.update(spawnCalls, (count) => count + 1);
        selectedTiers.push(launch.request.selectedTier);
        const registered = yield* launch.registerPrepared({
          capabilityBitmap: processHostCapabilityBit.targetWallTimeLimit,
          selectedTier: launch.request.selectedTier,
          targetTriple: launch.targetTriple,
        });
        const cleanup = yield* Deferred.make<
          ProcessCleanupOutcome,
          NodeRuntimeError
        >();
        const exit = yield* Deferred.make<
          ManagedProcessExit,
          NodeRuntimeError
        >();
        endings.push({ cleanup, exit });
        const closed = yield* Ref.make(false);
        const complete = Effect.gen(function* () {
          const first = yield* Ref.modify(closed, (current) => [
            !current,
            true,
          ]);
          if (!first) return;
          yield* Deferred.succeed(cleanup, {
            proof: "cooperative_known_descendants_absent",
            state: "clean",
          });
          yield* Deferred.succeed(exit, cleanExit);
        });
        const unsupported = () =>
          Effect.fail(
            makeNodeRuntimeError(
              "command_not_implemented",
              "The composed native-manager fixture exposes only close.",
            ),
          );
        const terminalIdentity = launch.request.interactiveTerminal;
        if (terminalIdentity === undefined) {
          return yield* Effect.fail(
            makeNodeRuntimeError(
              "internal_error",
              "The interactive Terminal launch identity is missing.",
            ),
          );
        }
        const process_: NativeProcessHostProcess = {
          capabilityBitmap: processHostCapabilityBit.targetWallTimeLimit,
          cleanup: Deferred.await(cleanup),
          exit: Deferred.await(exit),
          latestSnapshot: Effect.sync((): undefined => undefined),
          recentSnapshots: Effect.succeed([]),
          samplingDiagnostics: Effect.succeed({
            observedAtMilliseconds: [],
            retainedSampleCount: 0,
            sampleCount: 0,
          }),
          standardError: Stream.empty,
          standardOutput: Stream.empty,
          terminalControl: {
            close: (identity) =>
              Effect.gen(function* () {
                if (
                  identity.terminalId !== terminalIdentity.terminalId ||
                  identity.generation !== terminalIdentity.generation ||
                  identity.nativeOperationSequence !== 2
                ) {
                  return yield* Effect.fail(
                    makeNodeRuntimeError(
                      "internal_error",
                      "The Terminal cleanup identity is not exact.",
                    ),
                  );
                }
                yield* Ref.update(closeCalls, (count) => count + 1);
                yield* complete;
                return {
                  ...identity,
                  cleanup: {
                    proof: "cooperative_known_descendants_absent",
                    state: "clean",
                  },
                  operation: "close",
                } as const;
              }),
            resize: unsupported,
            signal: unsupported,
            write: unsupported,
          },
          terminate: Ref.update(
            genericTerminateCalls,
            (count) => count + 1,
          ).pipe(
            Effect.andThen(complete),
            Effect.as({
              proof: "cooperative_known_descendants_absent",
              state: "clean",
            } as const),
          ),
          treeId: registered.treeId,
        };
        processes.push(process_);
        return process_;
      }),
  };
  const manager = yield* makeNativeProcessResourceManager(
    adapter,
    targetTriple,
    nativeRuntimes[targetTriple],
  ).pipe(
    Effect.provideService(
      CgroupDelegation,
      CgroupDelegation.of({ state: Effect.succeed("delegated") }),
    ),
    Effect.provideService(
      LandlockAbi,
      LandlockAbi.of({ state: Effect.succeed("scoped") }),
    ),
  );
  return {
    closeCalls,
    endings,
    genericTerminateCalls,
    manager,
    processes,
    selectedTiers,
    spawnCalls,
  };
});

const waitForManagerIdle = Effect.fn("LiveTerminalTest.waitForManagerIdle")(
  function* (
    manager: ProcessResourceManagerService,
    remaining = 100,
  ): Effect.fn.Return<void, NodeRuntimeError> {
    if ((yield* manager.activeCount) === 0) return;
    if (remaining === 0) {
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "internal_error",
          "The composed native manager did not settle its retained handle.",
        ),
      );
    }
    yield* Effect.yieldNow;
    return yield* waitForManagerIdle(manager, remaining - 1);
  },
);

const makeState = Effect.fn("LiveTerminalTest.makeState")(function* (
  database: NodeDatabaseResource,
  inspector: RepositoryInspector["Service"],
  manager: ProcessResourceManagerService,
): Effect.fn.Return<LiveTerminalRuntimeState, never, Scope.Scope> {
  return {
    active: new Map(),
    database,
    fatal: yield* Deferred.make<never, NodeRuntimeError>(),
    fibers: yield* FiberSet.make<unknown, never>(),
    inspector,
    launchAdmission: yield* Semaphore.make(2),
    manager,
    output: yield* makeLiveTerminalOutput(),
    scope: yield* Effect.scope,
  };
});

/** The harness manager, handing out a Terminal that holds a helper lease. */
const leasedManager = (
  harness: ProcessHarness,
): ProcessResourceManagerService => ({
  ...harness.manager,
  spawn: (request) =>
    harness.manager.spawn(request).pipe(
      Effect.as({
        ...harness.process,
        lease: { adoption: keptTerminalAdoption, keep: Effect.void },
      }),
    ),
});

const recordsIn = (paths: ResolvedProfilePaths) =>
  makeKeptTerminalRecords(keptTerminalDirectory(paths.stateDirectory)).pipe(
    Effect.provide(NodeFileSystem.layer),
  );

const testLayer = Layer.mergeAll(
  NodeDatabase.layer,
  RepositoryInspector.layer,
).pipe(Layer.provideMerge(ProcessResourceManager.layer));

const withFixture = <TValue>(
  operation: (input: {
    readonly database: NodeDatabaseResource;
    readonly inspector: RepositoryInspector["Service"];
    readonly paths: ResolvedProfilePaths;
  }) => Effect.Effect<TValue, NodeRuntimeError, Scope.Scope>,
): Promise<TValue> =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const root = yield* Effect.acquireRelease(
          Effect.promise(() => mkdtemp(join(tmpdir(), "maia-live-launch-"))),
          (path) =>
            Effect.promise(() => rm(path, { force: true, recursive: true })),
        );
        const paths = profilePaths(root);
        const databaseService = yield* NodeDatabase;
        const inspector = yield* RepositoryInspector;
        const database = yield* Effect.acquireRelease(
          databaseService.acquire(paths),
          (resource) => resource.release.pipe(Effect.orDie),
        );
        yield* Effect.promise(() => seedWorkspace(paths));
        return yield* operation({ database, inspector, paths });
      }).pipe(Effect.provide(testLayer)),
    ),
  );

const storageFacts = (paths: ResolvedProfilePaths) => {
  const database = new DatabaseSync(paths.databasePath);
  const facts = database
    .prepare(
      `SELECT mutation.dispatch_state AS dispatchState,
        mutation.unknown_reason AS unknownReason,
        session.cleanup_state AS cleanupState,
        session.state AS state,
        (SELECT COUNT(*) FROM command_receipts) AS receiptCount
       FROM terminal_live_mutations mutation
       JOIN terminal_live_sessions session
         ON session.terminal_id = mutation.terminal_id
       WHERE mutation.method = 'terminal.create'`,
    )
    .get() as {
    readonly cleanupState: string;
    readonly dispatchState: string;
    readonly receiptCount: number;
    readonly state: string;
    readonly unknownReason: null | string;
  };
  database.close();
  return facts;
};

const waitForSessionSettled = Effect.fn(
  "LiveTerminalTest.waitForSessionSettled",
)(function* (
  paths: ResolvedProfilePaths,
  remaining = 100,
): Effect.fn.Return<string> {
  const { state } = storageFacts(paths);
  if (state !== "running" || remaining === 0) return state;
  yield* Effect.yieldNow;
  return yield* waitForSessionSettled(paths, remaining - 1);
});

describe.skipIf(process.platform === "darwin" || process.platform === "linux")(
  "live Terminal launch platform gate",
  () => {
    it("fails closed before storage or spawn off macOS and Linux", async () => {
      const result = await withFixture(({ database, inspector, paths }) =>
        Effect.gen(function* () {
          const harness = yield* makeProcessHarness();
          const state = yield* makeState(database, inspector, harness.manager);
          const failure = yield* Effect.result(
            liveTerminalLaunchInternals.createLiveTerminalWithDependencies(
              state,
              parameters,
              { environment, supervise: () => Effect.void },
            ),
          );
          return {
            facts: storageFacts(paths),
            failure,
            spawnCalls: yield* Ref.get(harness.spawnCalls),
          };
        }),
      );
      expect(result).toMatchObject({
        facts: undefined,
        failure: {
          _tag: "Failure",
          failure: {
            code: "command_not_implemented",
            message: "Interactive live Terminals run on macOS and Linux only.",
          },
        },
        spawnCalls: 0,
      });
    });
  },
);

describe.skipIf(process.platform !== "darwin" && process.platform !== "linux")(
  "live Terminal launch boundary",
  () => {
    it("does not cross attempted or spawn when environment admission fails", async () => {
      const result = await withFixture(({ database, inspector, paths }) =>
        Effect.gen(function* () {
          const harness = yield* makeProcessHarness();
          const state = yield* makeState(database, inspector, harness.manager);
          const failure = yield* Effect.result(
            liveTerminalLaunchInternals.createLiveTerminalWithDependencies(
              state,
              parameters,
              {
                environment: () =>
                  Effect.fail(
                    makeNodeRuntimeError(
                      "path_invalid",
                      "The test environment is invalid.",
                    ),
                  ),
                supervise: () => Effect.void,
              },
            ),
          );
          return {
            facts: storageFacts(paths),
            failure,
            spawnCalls: yield* Ref.get(harness.spawnCalls),
          };
        }),
      );
      expect(result).toMatchObject({
        facts: {
          dispatchState: "prepared",
          receiptCount: 0,
          state: "creating",
          unknownReason: nullValue,
        },
        failure: { _tag: "Failure", failure: { code: "path_invalid" } },
        spawnCalls: 0,
      });
    });

    it("leaves no attempted effect when interrupted during preflight", async () => {
      const result = await withFixture(({ database, inspector, paths }) =>
        Effect.gen(function* () {
          const harness = yield* makeProcessHarness();
          const entered = yield* Deferred.make<true>();
          const blockedInspector: RepositoryInspector["Service"] = {
            ...inspector,
            revalidate: () =>
              Deferred.succeed(entered, true).pipe(
                Effect.andThen(Effect.never),
              ),
          };
          const state = yield* makeState(
            database,
            blockedInspector,
            harness.manager,
          );
          const fiber = yield* liveTerminalLaunchInternals
            .createLiveTerminalWithDependencies(state, parameters, {
              environment,
              supervise: () => Effect.void,
            })
            .pipe(Effect.forkChild);
          yield* Deferred.await(entered);
          yield* Fiber.interrupt(fiber);
          return {
            facts: storageFacts(paths),
            spawnCalls: yield* Ref.get(harness.spawnCalls),
          };
        }),
      );
      expect(result).toEqual({
        facts: {
          cleanupState: "pending",
          dispatchState: "prepared",
          receiptCount: 0,
          state: "creating",
          unknownReason: nullValue,
        },
        spawnCalls: 0,
      });
    });

    it("records unknown without a handle when bounded spawn is interrupted", async () => {
      const result = await withFixture(({ database, inspector, paths }) =>
        Effect.gen(function* () {
          const harness = yield* makeProcessHarness();
          const entered = yield* Deferred.make<true>();
          const manager: ProcessResourceManagerService = {
            ...harness.manager,
            spawn: () =>
              Deferred.succeed(entered, true).pipe(
                Effect.andThen(Effect.never),
              ),
          };
          const state = yield* makeState(database, inspector, manager);
          const fiber = yield* liveTerminalLaunchInternals
            .createLiveTerminalWithDependencies(state, parameters, {
              environment,
              supervise: () => Effect.void,
            })
            .pipe(Effect.forkChild);
          yield* Deferred.await(entered);
          yield* Fiber.interrupt(fiber);
          return {
            activeCount: yield* manager.activeCount,
            facts: storageFacts(paths),
          };
        }),
      );
      expect(result).toEqual({
        activeCount: 0,
        facts: {
          cleanupState: "unknown",
          dispatchState: "outcome_unknown",
          receiptCount: 1,
          state: "disconnected",
          unknownReason: "interrupted",
        },
      });
    });

    it.each([
      ["post-handle interruption", "interrupt"],
      ["supervisor failure", "failure"],
    ] as const)(
      "cleans the retained handle on %s",
      async (_label, behavior) => {
        const result = await withFixture(({ database, inspector, paths }) =>
          Effect.gen(function* () {
            const harness = yield* makeProcessHarness();
            const entered = yield* Deferred.make<true>();
            const state = yield* makeState(
              database,
              inspector,
              harness.manager,
            );
            const launch =
              liveTerminalLaunchInternals.createLiveTerminalWithDependencies(
                state,
                parameters,
                {
                  environment,
                  supervise: () =>
                    behavior === "failure"
                      ? Effect.fail(
                          makeNodeRuntimeError(
                            "internal_error",
                            "The test supervisor failed.",
                          ),
                        )
                      : Deferred.succeed(entered, true).pipe(
                          Effect.andThen(Effect.never),
                        ),
                },
              );
            const outcome =
              behavior === "interrupt"
                ? yield* Effect.gen(function* () {
                    const fiber = yield* launch.pipe(Effect.forkChild);
                    yield* Deferred.await(entered);
                    return yield* Fiber.interrupt(fiber);
                  })
                : yield* launch;
            return {
              activeCount: yield* harness.manager.activeCount,
              closeCalls: yield* Ref.get(harness.closeCalls),
              facts: storageFacts(paths),
              outcome,
              runtimeActive: state.active.size,
            };
          }),
        );
        expect(result).toMatchObject({
          activeCount: 0,
          closeCalls: 1,
          facts: {
            cleanupState: "known_identity_members_complete",
            dispatchState: "outcome_unknown",
            receiptCount: 1,
            state: "exited",
            unknownReason: "native_acknowledgement_lost",
          },
          runtimeActive: 0,
        });
      },
    );

    it("cleans the retained handle when acknowledgement persistence fails", async () => {
      const result = await withFixture(({ database, inspector, paths }) =>
        Effect.gen(function* () {
          const harness = yield* makeProcessHarness();
          const failingDatabase: NodeDatabaseResource = {
            ...database,
            acknowledgeLiveTerminalCreate: () =>
              Effect.fail(
                makeNodeRuntimeError(
                  "storage_failed",
                  "The test acknowledgement store failed.",
                ),
              ),
          };
          const state = yield* makeState(
            failingDatabase,
            inspector,
            harness.manager,
          );
          const outcome =
            yield* liveTerminalLaunchInternals.createLiveTerminalWithDependencies(
              state,
              parameters,
              { environment, supervise: () => Effect.void },
            );
          return {
            activeCount: yield* harness.manager.activeCount,
            closeCalls: yield* Ref.get(harness.closeCalls),
            facts: storageFacts(paths),
            outcome,
          };
        }),
      );
      expect(result).toMatchObject({
        activeCount: 0,
        closeCalls: 1,
        facts: {
          cleanupState: "known_identity_members_complete",
          dispatchState: "outcome_unknown",
          receiptCount: 1,
          state: "exited",
          unknownReason: "native_acknowledgement_lost",
        },
        outcome: { outcome: "outcome_unknown" },
      });
    });

    it.each(["supervisor", "ack-store"] as const)(
      "settles the real native manager handle exactly once after %s failure",
      async (failurePoint) => {
        const result = await withFixture(({ database, inspector, paths }) =>
          Effect.gen(function* () {
            const harness = yield* makeNativeManagerHarness();
            const failingDatabase: NodeDatabaseResource =
              failurePoint === "ack-store"
                ? {
                    ...database,
                    acknowledgeLiveTerminalCreate: () =>
                      Effect.fail(
                        makeNodeRuntimeError(
                          "storage_failed",
                          "The composed acknowledgement store failed.",
                        ),
                      ),
                  }
                : database;
            const state = yield* makeState(
              failingDatabase,
              inspector,
              harness.manager,
            );
            const supervise = (
              runtime: LiveTerminalRuntimeState,
              terminalId: string,
              process_: ManagedInteractiveTerminalProcess,
            ) =>
              failurePoint === "supervisor"
                ? Effect.fail(
                    makeNodeRuntimeError(
                      "internal_error",
                      "The composed supervisor failed after handoff.",
                    ),
                  )
                : Effect.gen(function* () {
                    const active: ActiveTerminal = {
                      generation: 1,
                      mutationAdmission: yield* Semaphore.make(1),
                      process: process_,
                    };
                    runtime.active.set(terminalId, active);
                  });
            const outcome =
              yield* liveTerminalLaunchInternals.createLiveTerminalWithDependencies(
                state,
                parameters,
                { environment, supervise },
              );
            yield* waitForManagerIdle(harness.manager);
            const process_ = harness.processes.at(0);
            if (process_ === undefined) {
              return yield* Effect.fail(
                makeNodeRuntimeError(
                  "internal_error",
                  "The composed native process was not returned.",
                ),
              );
            }
            return {
              activeCount: yield* harness.manager.activeCount,
              cachedCleanup: yield* process_.cleanup,
              cachedExit: yield* process_.exit,
              closeCalls: yield* Ref.get(harness.closeCalls),
              facts: storageFacts(paths),
              genericTerminateCalls: yield* Ref.get(
                harness.genericTerminateCalls,
              ),
              outcome,
              runtimeActive: state.active.size,
              spawnCalls: yield* Ref.get(harness.spawnCalls),
            };
          }),
        );
        expect(result).toMatchObject({
          activeCount: 0,
          cachedCleanup: {
            proof: "cooperative_known_descendants_absent",
            state: "clean",
          },
          cachedExit: cleanExit,
          closeCalls: 1,
          facts: {
            cleanupState: "known_identity_members_complete",
            dispatchState: "outcome_unknown",
            receiptCount: 1,
            state: "exited",
            unknownReason: "native_acknowledgement_lost",
          },
          genericTerminateCalls: 0,
          outcome: { outcome: "outcome_unknown" },
          runtimeActive: 0,
          spawnCalls: 1,
        });
      },
    );

    it.each(["darwin-arm64", "linux-x64"] as const)(
      "runs a person's Terminal in the interactive tier on %s",
      async (targetTriple) => {
        const result = await withFixture(({ database, inspector }) =>
          Effect.gen(function* () {
            const harness = yield* makeNativeManagerHarness(targetTriple);
            const state = yield* makeState(
              database,
              inspector,
              harness.manager,
            );
            const outcome =
              yield* liveTerminalLaunchInternals.createLiveTerminalWithDependencies(
                state,
                parameters,
                {
                  environment,
                  supervise: (runtime, terminalId, process_) =>
                    Effect.gen(function* () {
                      runtime.active.set(terminalId, {
                        generation: 1,
                        mutationAdmission: yield* Semaphore.make(1),
                        process: process_,
                      });
                    }),
                },
              );
            return { outcome, selectedTiers: harness.selectedTiers };
          }),
        );
        expect(result).toMatchObject({
          outcome: { delivery: "new", outcome: "acknowledged" },
          selectedTiers: ["local_user_interactive_terminal"],
        });
      },
    );

    it("records a program's own exit once its cleanup proof arrives", async () => {
      const result = await withFixture(({ database, inspector, paths }) =>
        Effect.gen(function* () {
          const harness = yield* makeNativeManagerHarness("linux-x64");
          const state = yield* makeState(database, inspector, harness.manager);
          yield* liveTerminalLaunchInternals.createLiveTerminalWithDependencies(
            state,
            parameters,
            { environment, supervise: superviseLiveTerminalProcess },
          );
          const ending = harness.endings.at(0);
          if (ending === undefined) {
            return yield* Effect.fail(
              makeNodeRuntimeError(
                "internal_error",
                "The composed native process was not launched.",
              ),
            );
          }
          // The helper sends EXIT, then CLEANUP once the tree is empty.
          yield* Deferred.succeed(ending.exit, {
            code: 127,
            signal: nullValue,
            state: "exited",
          });
          const beforeProof = yield* waitForSessionSettled(paths);
          yield* Deferred.succeed(ending.cleanup, {
            proof: "cooperative_known_descendants_absent",
            state: "clean",
          });
          yield* waitForManagerIdle(harness.manager);
          yield* waitForSessionSettled(paths);
          return {
            beforeProof,
            closeCalls: yield* Ref.get(harness.closeCalls),
            facts: storageFacts(paths),
            runtimeActive: state.active.size,
          };
        }),
      );
      expect(result).toMatchObject({
        beforeProof: "running",
        closeCalls: 0,
        facts: {
          cleanupState: "known_identity_members_complete",
          state: "exited",
        },
        runtimeActive: 0,
      });
    });

    it("stores a leased Terminal's adoption record until the Terminal ends", async () => {
      const result = await withFixture(({ database, inspector, paths }) =>
        Effect.gen(function* () {
          const harness = yield* makeProcessHarness();
          const records = yield* recordsIn(paths);
          const state = {
            ...(yield* makeState(database, inspector, leasedManager(harness))),
            records,
          };
          yield* liveTerminalLaunchInternals.createLiveTerminalWithDependencies(
            state,
            parameters,
            { environment, supervise: superviseLiveTerminalProcess },
          );
          const [terminalId = ""] = yield* records.ids;
          const stored = Option.getOrUndefined(yield* records.read(terminalId));
          yield* harness.process.terminalControl.close({
            generation: 1,
            nativeOperationSequence: 2,
            terminalId,
          });
          yield* FiberSet.awaitEmpty(state.fibers);
          return { after: yield* records.ids, stored, terminalId };
        }),
      );
      expect(result.after).toEqual([]);
      expect(result.stored).toMatchObject({
        adoption: keptTerminalAdoption,
        request: {
          interactiveTerminal: {
            generation: 1,
            nativeOperationSequence: 1,
            terminalId: result.terminalId,
          },
          owner: {
            kind: "interactive-terminal",
            terminalId: result.terminalId,
          },
        },
      });
    });

    it.each(["without a lease", "when acknowledgement is lost"] as const)(
      "leaves no record for a Terminal %s",
      async (scenario) => {
        const lost = scenario === "when acknowledgement is lost";
        const ids = await withFixture(({ database, inspector, paths }) =>
          Effect.gen(function* () {
            const harness = yield* makeProcessHarness();
            const records = yield* recordsIn(paths);
            const manager = lost ? leasedManager(harness) : harness.manager;
            const state = {
              ...(yield* makeState(database, inspector, manager)),
              records,
            };
            yield* liveTerminalLaunchInternals.createLiveTerminalWithDependencies(
              state,
              parameters,
              {
                environment,
                supervise: () =>
                  lost
                    ? Effect.fail(
                        makeNodeRuntimeError(
                          "internal_error",
                          "The test supervisor failed.",
                        ),
                      )
                    : Effect.void,
              },
            );
            return yield* records.ids;
          }),
        );
        expect(ids).toEqual([]);
      },
    );

    it("times out an unreturned handle and never starts supervision", async () => {
      const result = await withFixture(({ database, inspector, paths }) =>
        Effect.gen(function* () {
          const harness = yield* makeProcessHarness();
          const supervised = yield* Ref.make(0);
          const manager: ProcessResourceManagerService = {
            ...harness.manager,
            spawn: () => Effect.never,
          };
          const state = yield* makeState(database, inspector, manager);
          const outcome =
            yield* liveTerminalLaunchInternals.createLiveTerminalWithDependencies(
              state,
              parameters,
              {
                environment,
                supervise: () => Ref.update(supervised, (count) => count + 1),
              },
            );
          return {
            facts: storageFacts(paths),
            outcome,
            supervised: yield* Ref.get(supervised),
          };
        }),
      );
      expect(result).toMatchObject({
        facts: {
          cleanupState: "unknown",
          dispatchState: "outcome_unknown",
          state: "disconnected",
          unknownReason: "deadline_exceeded",
        },
        outcome: { outcome: "outcome_unknown" },
        supervised: 0,
      });
    }, 10_000);

    it("acknowledges once and resolves a duplicate without another spawn", async () => {
      const result = await withFixture(({ database, inspector }) =>
        Effect.gen(function* () {
          const harness = yield* makeProcessHarness();
          const state = yield* makeState(database, inspector, harness.manager);
          const first =
            yield* liveTerminalLaunchInternals.createLiveTerminalWithDependencies(
              state,
              parameters,
              { environment, supervise: () => Effect.void },
            );
          const duplicate =
            yield* liveTerminalLaunchInternals.createLiveTerminalWithDependencies(
              state,
              parameters,
              { environment, supervise: () => Effect.void },
            );
          return {
            duplicate,
            first,
            spawnCalls: yield* Ref.get(harness.spawnCalls),
          };
        }),
      );
      expect(result).toMatchObject({
        duplicate: {
          delivery: "duplicate",
          outcome: "acknowledged",
          receipt: { delivery: "duplicate" },
        },
        first: {
          delivery: "new",
          outcome: "acknowledged",
          receipt: { delivery: "new" },
        },
        spawnCalls: 1,
      });
    });

    it.each([
      "before-dispatch",
      "after-dispatch",
      "after-acknowledgement",
    ] as const)(
      "keeps native control interruption %s fail-closed and idempotent",
      async (phase) => {
        const result = await withFixture(({ database, inspector, paths }) =>
          Effect.gen(function* () {
            const harness = yield* makeProcessHarness();
            const boundary = yield* Deferred.make<true>();
            const contenderChecked = yield* Deferred.make<true>();
            const blockPreparation = yield* Ref.make(
              phase === "before-dispatch",
            );
            const blockAcknowledgement = yield* Ref.make(
              phase === "after-acknowledgement",
            );
            const observeContender = yield* Ref.make(false);
            const observedFindCalls = yield* Ref.make(0);
            const nativeCalls = yield* Ref.make(0);
            const mutationCommandId = "command_native_interrupt_resize";
            const process_: ManagedInteractiveTerminalProcess = {
              ...harness.process,
              terminalControl: {
                ...harness.process.terminalControl,
                resize: (request) =>
                  Ref.update(nativeCalls, (count) => count + 1).pipe(
                    Effect.andThen(
                      phase === "after-dispatch"
                        ? Deferred.succeed(boundary, true).pipe(
                            Effect.andThen(Effect.never),
                          )
                        : Effect.succeed({
                            ...request,
                            operation: "resize" as const,
                          }),
                    ),
                  ),
              },
            };
            const manager: ProcessResourceManagerService = {
              ...harness.manager,
              spawn: (request) =>
                harness.manager.spawn(request).pipe(Effect.as(process_)),
            };
            const testDatabase: NodeDatabaseResource = {
              ...database,
              findCommand: (input) =>
                database
                  .findCommand(input)
                  .pipe(
                    Effect.tap(() =>
                      Ref.get(observeContender).pipe(
                        Effect.flatMap((observe) =>
                          observe && input.commandId === mutationCommandId
                            ? Ref.updateAndGet(
                                observedFindCalls,
                                (count) => count + 1,
                              ).pipe(
                                Effect.flatMap((count) =>
                                  count === 1
                                    ? Deferred.succeed(contenderChecked, true)
                                    : Effect.void,
                                ),
                              )
                            : Effect.void,
                        ),
                      ),
                    ),
                  ),
              ...(phase === "before-dispatch"
                ? {
                    prepareLiveTerminalNativeMutation: (input) =>
                      database
                        .prepareLiveTerminalNativeMutation(input)
                        .pipe(
                          Effect.flatMap((prepared) =>
                            Ref.getAndSet(blockPreparation, false).pipe(
                              Effect.flatMap((block) =>
                                block
                                  ? Deferred.succeed(boundary, true).pipe(
                                      Effect.andThen(Effect.never),
                                    )
                                  : Effect.succeed(prepared),
                              ),
                            ),
                          ),
                        ),
                  }
                : {}),
              ...(phase === "after-acknowledgement"
                ? {
                    acknowledgeLiveTerminalNativeMutation: (input) =>
                      database
                        .acknowledgeLiveTerminalNativeMutation(input)
                        .pipe(
                          Effect.flatMap((acknowledged) =>
                            Ref.getAndSet(blockAcknowledgement, false).pipe(
                              Effect.flatMap((block) =>
                                block
                                  ? Deferred.succeed(boundary, true).pipe(
                                      Effect.andThen(Effect.never),
                                    )
                                  : Effect.succeed(acknowledged),
                              ),
                            ),
                          ),
                        ),
                  }
                : {}),
            };
            const state = yield* makeState(testDatabase, inspector, manager);
            const created =
              yield* liveTerminalLaunchInternals.createLiveTerminalWithDependencies(
                state,
                parameters,
                {
                  environment,
                  supervise: (runtime, terminalId, process) =>
                    Effect.gen(function* () {
                      const active: ActiveTerminal = {
                        generation: 1,
                        mutationAdmission: yield* Semaphore.make(1),
                        process,
                      };
                      runtime.active.set(terminalId, active);
                    }),
                },
              );
            if (created.outcome !== "acknowledged") {
              return yield* Effect.fail(
                makeNodeRuntimeError(
                  "internal_error",
                  "The interruption fixture Terminal did not start.",
                ),
              );
            }
            const terminalId = created.terminal.id;
            const requestParameters = {
              commandId: "command_native_interrupt_request",
              requestedLeaseDurationMs: 30_000,
              terminalGeneration: 1,
              terminalId,
            } as const;
            const requested = yield* database.requestLiveTerminalController({
              parameters: requestParameters,
              requestDigest: liveTerminalCommandRequestDigest(
                "terminal.controller.request",
                requestParameters,
              ),
            });
            if (requested.outcome !== "acknowledged") {
              return yield* Effect.fail(
                makeNodeRuntimeError(
                  "internal_error",
                  "The interruption fixture controller request failed.",
                ),
              );
            }
            const acquireParameters = {
              commandId: "command_native_interrupt_acquire",
              controllerRequestId: requested.controllerRequest.id,
              expectedTerminalRevision: created.terminal.revision,
              terminalGeneration: 1,
              terminalId,
            } as const;
            const acquired = yield* database.acquireLiveTerminalController({
              parameters: acquireParameters,
              requestDigest: liveTerminalCommandRequestDigest(
                "terminal.controller.acquire",
                acquireParameters,
              ),
            });
            if (acquired.outcome !== "acknowledged") {
              return yield* Effect.fail(
                makeNodeRuntimeError(
                  "internal_error",
                  "The interruption fixture controller acquisition failed.",
                ),
              );
            }
            const queuedParameters = {
              commandId: "command_native_interrupt_queued_request",
              requestedLeaseDurationMs: 30_000,
              terminalGeneration: 1,
              terminalId,
            } as const;
            const queued = yield* database.requestLiveTerminalController({
              parameters: queuedParameters,
              requestDigest: liveTerminalCommandRequestDigest(
                "terminal.controller.request",
                queuedParameters,
              ),
            });
            if (queued.outcome !== "acknowledged") {
              return yield* Effect.fail(
                makeNodeRuntimeError(
                  "internal_error",
                  "The interruption fixture queued request failed.",
                ),
              );
            }
            const resizeParameters = {
              columns: 100,
              commandId: mutationCommandId,
              controller: {
                epoch: acquired.lease.epoch,
                expiresAt: acquired.lease.expiresAt,
                id: acquired.lease.id,
                revision: acquired.lease.revision,
                terminalGeneration: 1,
                terminalId,
              },
              expectedTerminalRevision: acquired.receipt.terminalRevision,
              rows: 40,
              terminalId,
            } as const;
            const operation = yield* performLiveTerminalNative(
              state,
              "terminal.session.resize",
              resizeParameters,
            ).pipe(Effect.forkChild);
            yield* Deferred.await(boundary);
            yield* Ref.set(observeContender, true);
            const contender = yield* performLiveTerminalNative(
              state,
              "terminal.session.resize",
              resizeParameters,
            ).pipe(Effect.forkChild);
            yield* Deferred.await(contenderChecked);
            const readFacts = () => {
              const persisted = new DatabaseSync(paths.databasePath, {
                readOnly: true,
              });
              const facts = persisted
                .prepare(
                  `SELECT mutation.dispatch_state AS dispatchState,
                mutation.unknown_reason AS unknownReason,
                (SELECT state FROM terminal_live_controller_leases lease
                 WHERE lease.lease_id = ?) AS controllerState,
                (SELECT state FROM terminal_live_controller_requests request
                 WHERE request.controller_request_id = ?) AS queuedState,
                (SELECT denial_reason FROM terminal_live_controller_requests request
                 WHERE request.controller_request_id = ?) AS queuedDenialReason,
                (SELECT state FROM terminal_live_sessions session
                 WHERE session.terminal_id = ?) AS terminalState,
                (SELECT COUNT(*) FROM command_receipts receipt
                 WHERE receipt.command_id = mutation.command_id) AS receiptCount
               FROM terminal_live_mutations mutation
               WHERE mutation.command_id = ?`,
                )
                .get(
                  acquired.lease.id,
                  queued.controllerRequest.id,
                  queued.controllerRequest.id,
                  terminalId,
                  resizeParameters.commandId,
                );
              const events = persisted
                .prepare(
                  `SELECT event_type AS eventType FROM terminal_live_events
               WHERE terminal_id = ? AND event_cursor > ?
               ORDER BY event_cursor`,
                )
                .all(terminalId, BigInt(created.terminal.eventHead))
                .map(
                  (event) =>
                    (event as { readonly eventType: string }).eventType,
                );
              persisted.close();
              return { ...facts, events };
            };
            const atBoundary = readFacts();
            yield* Fiber.interrupt(operation);
            const operationExit = yield* Fiber.await(operation);
            const retried = yield* Fiber.join(contender);
            return {
              atBoundary,
              nativeCalls: yield* Ref.get(nativeCalls),
              observedFindCalls: yield* Ref.get(observedFindCalls),
              operationExit: {
                dies: Exit.hasDies(operationExit),
                fails: Exit.hasFails(operationExit),
                interrupts: Exit.hasInterrupts(operationExit),
              },
              retried: {
                outcome: retried.outcome,
                receiptDelivery:
                  "receipt" in retried ? retried.receipt.delivery : nullValue,
                replay: "replay" in retried ? retried.replay : nullValue,
              },
              settled: readFacts(),
            };
          }),
        );
        const expected = new Map([
          [
            "before-dispatch",
            {
              atBoundary: {
                controllerState: "active",
                dispatchState: "prepared",
                events: [],
                queuedDenialReason: nullValue,
                queuedState: "pending",
                receiptCount: 0,
                terminalState: "running",
                unknownReason: nullValue,
              },
              nativeCalls: 1,
              observedFindCalls: 2,
              operationExit: { dies: false, fails: false, interrupts: true },
              retried: {
                outcome: "acknowledged",
                receiptDelivery: "new",
                replay: nullValue,
              },
              settled: {
                controllerState: "active",
                dispatchState: "acknowledged",
                events: [],
                queuedDenialReason: nullValue,
                queuedState: "pending",
                receiptCount: 1,
                terminalState: "running",
                unknownReason: nullValue,
              },
            },
          ],
          [
            "after-dispatch",
            {
              atBoundary: {
                controllerState: "active",
                dispatchState: "attempted",
                events: [],
                queuedDenialReason: nullValue,
                queuedState: "pending",
                receiptCount: 0,
                terminalState: "running",
                unknownReason: nullValue,
              },
              nativeCalls: 1,
              observedFindCalls: 3,
              operationExit: {
                dies: false,
                fails: false,
                interrupts: true,
              },
              retried: {
                outcome: "outcome_unknown",
                receiptDelivery: nullValue,
                replay: "forbidden",
              },
              settled: {
                controllerState: "revoked",
                dispatchState: "outcome_unknown",
                events: ["controller-revoked", "lifecycle-transition"],
                queuedDenialReason: "policy",
                queuedState: "denied",
                receiptCount: 1,
                terminalState: "disconnected",
                unknownReason: "interrupted",
              },
            },
          ],
          [
            "after-acknowledgement",
            {
              atBoundary: {
                controllerState: "active",
                dispatchState: "acknowledged",
                events: [],
                queuedDenialReason: nullValue,
                queuedState: "pending",
                receiptCount: 1,
                terminalState: "running",
                unknownReason: nullValue,
              },
              nativeCalls: 1,
              observedFindCalls: 2,
              operationExit: {
                dies: false,
                fails: false,
                interrupts: true,
              },
              retried: {
                outcome: "acknowledged",
                receiptDelivery: "duplicate",
                replay: nullValue,
              },
              settled: {
                controllerState: "active",
                dispatchState: "acknowledged",
                events: [],
                queuedDenialReason: nullValue,
                queuedState: "pending",
                receiptCount: 1,
                terminalState: "running",
                unknownReason: nullValue,
              },
            },
          ],
        ] as const);
        expect(result).toEqual(expected.get(phase));
      },
    );
  },
);

const refusedBeforeStorage = (
  createParameters: typeof parameters & {
    readonly program?: { readonly argv: string[]; readonly name: string };
  },
  terminalEnvironment = environment,
) =>
  withFixture(({ database, inspector, paths }) =>
    Effect.gen(function* () {
      const harness = yield* makeProcessHarness();
      const state = yield* makeState(database, inspector, harness.manager);
      const failure = yield* Effect.result(
        liveTerminalLaunchInternals.createLiveTerminalWithDependencies(
          state,
          createParameters,
          { environment: terminalEnvironment, supervise: () => Effect.void },
        ),
      );
      return {
        facts: storageFacts(paths),
        failure,
        spawnCalls: yield* Ref.get(harness.spawnCalls),
      };
    }),
  );

describe.skipIf(process.platform !== "darwin" && process.platform !== "linux")(
  "live Terminal shell and program list",
  () => {
    it("refuses an unlisted program before storage or spawn", async () => {
      expect(
        await refusedBeforeStorage({
          ...parameters,
          program: { argv: [], name: "vim" },
        }),
      ).toMatchObject({
        facts: undefined,
        failure: {
          _tag: "Failure",
          failure: {
            code: "terminal_program_not_admitted",
            message:
              "vim is not a listed Terminal program; listed: claude, codex.",
          },
        },
        spawnCalls: 0,
      });
    });

    it("refuses a login shell the list does not hold before spawn", async () => {
      const result = await refusedBeforeStorage(parameters, () =>
        environment().pipe(
          Effect.map((values) => ({ ...values, ["SHELL"]: "/bin/sh" })),
        ),
      );
      expect(result).toMatchObject({
        failure: {
          _tag: "Failure",
          failure: { code: "terminal_program_not_admitted" },
        },
        spawnCalls: 0,
      });
    });

    it("admits the account's login shell only when the list holds it", () => {
      const account = { homedir: "/home/test", username: "test" };
      expect(
        liveTerminalLaunchInternals.admittedTerminalAccount({
          ...account,
          shell: "/usr/bin/bash",
        }),
      ).toEqual({ ...account, shell: "/usr/bin/bash" });
      expect(() =>
        liveTerminalLaunchInternals.admittedTerminalAccount({
          ...account,
          shell: "/usr/bin/fish",
        }),
      ).toThrow(
        expect.objectContaining({ code: "terminal_program_not_admitted" }),
      );
      expect(() =>
        liveTerminalLaunchInternals.admittedTerminalAccount({
          ...account,
          shell: "/bin/zsh",
          username: "",
        }),
      ).toThrow(expect.objectContaining({ code: "path_invalid" }));
    });

    it("gives a Terminal the system PATH, so listed programs in /usr/local/bin resolve", () => {
      const terminal = liveTerminalLaunchInternals.accountEnvironment({
        homedir: "/home/test",
        shell: "/usr/bin/bash",
        username: "test",
      });
      expect(terminal.PATH?.split(":")).toEqual([
        "/usr/local/bin",
        "/usr/bin",
        "/bin",
        "/usr/sbin",
        "/sbin",
      ]);
    });

    it("starts a listed program through the login shell with argv items", async () => {
      const requests = await withFixture(({ database, inspector }) =>
        Effect.gen(function* () {
          const harness = yield* makeProcessHarness();
          const state = yield* makeState(database, inspector, harness.manager);
          yield* liveTerminalLaunchInternals.createLiveTerminalWithDependencies(
            state,
            {
              ...parameters,
              program: { argv: ["--help", "a b"], name: "codex" },
            },
            { environment, supervise: () => Effect.void },
          );
          yield* liveTerminalLaunchInternals.createLiveTerminalWithDependencies(
            state,
            { ...parameters, commandId: "command_launch_shell" },
            { environment, supervise: () => Effect.void },
          );
          return yield* Ref.get(harness.requests);
        }),
      );
      expect(
        requests.map((request) => ({
          arguments_: request.arguments_,
          executable: request.executable,
          shell: request.environment.SHELL,
        })),
      ).toEqual([
        {
          arguments_: [
            "-l",
            "-i",
            "-c",
            'exec "$0" "$@"',
            "codex",
            "--help",
            "a b",
          ],
          executable: "/bin/zsh",
          shell: "/bin/zsh",
        },
        { arguments_: ["-l"], executable: "/bin/zsh", shell: "/bin/zsh" },
      ]);
    });
  },
);

describe.skipIf(process.platform !== "darwin" && process.platform !== "linux")(
  "live Terminal runtime after a helper is lost",
  () => {
    it("goes on serving and launches the next Terminal", async () => {
      const result = await withFixture(({ database, inspector, paths }) =>
        Effect.gen(function* () {
          const harness = yield* makeProcessHarness();
          const lose = yield* Deferred.make<true>();
          const spawned = yield* Ref.make(0);
          const manager: ProcessResourceManagerService = {
            ...harness.manager,
            spawn: (request) =>
              Ref.getAndUpdate(spawned, (count) => count + 1).pipe(
                Effect.flatMap((count) =>
                  count === 0
                    ? Effect.succeed(lostHelperTerminalProcess(lose))
                    : harness.manager.spawn(request),
                ),
              ),
          };
          const state = yield* makeState(database, inspector, manager);
          const dependencies = {
            environment,
            supervise: superviseLiveTerminalProcess,
          };
          const first =
            yield* liveTerminalLaunchInternals.createLiveTerminalWithDependencies(
              state,
              parameters,
              dependencies,
            );
          yield* Deferred.succeed(lose, true);
          const settled = yield* waitForSessionSettled(paths);
          const second =
            yield* liveTerminalLaunchInternals.createLiveTerminalWithDependencies(
              state,
              { ...parameters, commandId: "command_launch_after_loss" },
              dependencies,
            );
          if (second.outcome !== "acknowledged") {
            return yield* Effect.die("The second create was unknown.");
          }
          return {
            active: [...state.active.keys()],
            fatal: yield* Deferred.isDone(state.fatal),
            first: first.outcome,
            secondId: second.terminal.id,
            settled,
          };
        }),
      );
      expect(result).toEqual({
        active: [result.secondId],
        fatal: false,
        first: "acknowledged",
        secondId: result.secondId,
        settled: "disconnected",
      });
    });
  },
);
