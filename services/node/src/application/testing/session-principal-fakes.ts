import { Effect } from "effect";

import { CLAUDE_CODE_COMMANDS } from "../../harness/claude/index.js";
import { CODEX_COMMANDS } from "../../harness/codex/index.js";
import type {
  ActivationPreparation,
  ExecutorRegistry,
  ExecutorRuntimeService,
  ExecutorSessionActivationInput,
} from "../../harness/conversation/index.js";
import type { PiManagedRuntimeService } from "../../harness/pi-managed/index.js";
import { makeExecutorRegistry } from "../../harness/registry/index.js";
import type { PortProbe } from "../../port-lease/index.js";
import { RepositoryInspector } from "../../project-workspace/repository/index.js";
import { projectWorkspaceRequestDigest } from "../../project-workspace/storage/index.js";
import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import type { SecretStoreService } from "../../secret-store/index.js";
import type {
  SessionShipGit,
  SessionWorktreeService,
} from "../../session/worktree/index.js";
import type { NodeDatabaseResource } from "../../storage/database/index.js";
import { fixtureControlServices } from "../../testing/control-services.js";
import {
  steerUnsupported,
  testRegistration,
} from "../../testing/fake-runtimes/index.js";
import { makeMemorySecretStore } from "../../testing/memory-secret-store.js";
import type { ControlServices } from "../requests/index.js";

export const freePorts: PortProbe = {
  free: () => Effect.succeed(true),
  listening: () => Effect.succeed(false),
};

export const inspector = RepositoryInspector.of({
  inspect: () => Effect.die("Session principals must not inspect Git."),
  revalidate: () => Effect.void,
});

export const registerProject = (
  database: NodeDatabaseResource,
  ordinal = 1n,
) => {
  const parameters = {
    commandId: `command_s18_project_${String(ordinal)}`,
    expectedRevision: "0" as const,
    name: `Swarm ${String(ordinal)}`,
    rootPath: `/repositories/swarm-${String(ordinal)}`,
  };
  return database.registerProject({
    actorId: "actor_local_user",
    inspected: {
      branch: "main",
      dirty: false,
      gitCommonDirectory: `${parameters.rootPath}/.git`,
      gitCommonDirectoryIdentity: { device: 1n, inode: ordinal * 2n },
      headRevision: "e".repeat(40),
      rootIdentity: { device: 1n, inode: ordinal * 2n - 1n },
      rootPath: parameters.rootPath,
    },
    parameters,
    requestDigest: projectWorkspaceRequestDigest({
      method: "project.register",
      parameters,
    }),
    verifyRepositoryIdentity: Effect.void,
  });
};

/** A second Project and Workspace beside the fixture's own; returns the Workspace ID. */
export const registerOtherWorkspace = (database: NodeDatabaseResource) =>
  Effect.map(registerProject(database, 2n), (other) => other.workspace.id);

/** A second Project in its own Workspace, for what a Session of the first may not reach. */
export const registerOtherProject = (database: NodeDatabaseResource) =>
  Effect.map(registerProject(database, 2n), (other) => other.project.id);

/** The harness version a fake runtime reports unless a test names one. */
const TEST_HARNESS_VERSION = "0.0.0-test";

/** The launch a fake runtime reports at once, through the Node's own start callback. */
const reportStarted = (
  activation: {
    readonly onStarted: (binding: {
      readonly executableVersion: string;
      readonly runtimeSessionId: string;
      readonly runtimeThreadId: string;
    }) => Effect.Effect<void, NodeRuntimeError>;
    readonly sessionId: string;
  },
  executableVersion: string,
) =>
  activation.onStarted({
    executableVersion,
    runtimeSessionId: `runtime_${activation.sessionId}`,
    runtimeThreadId: `thread_${activation.sessionId}`,
  });

type Confirm = Effect.Effect<boolean, NodeRuntimeError>;

type Launch = { role?: string; sessionId: string; skills: string[] };

/** Runs the preparation as a runtime would, records the launch with the Skills it injected, and reports it started. */
const recordLaunch =
  (launched: Launch[], executableVersion: string) =>
  (
    activation: Parameters<typeof reportStarted>[0] &
      Pick<ExecutorSessionActivationInput, "prepare" | "role">,
  ) =>
    (
      activation.prepare ??
      Effect.succeed<ActivationPreparation>({ skills: [] })
    ).pipe(
      Effect.tap(({ skills }) =>
        Effect.sync(() => {
          launched.push({
            ...(activation.role === undefined ? {} : { role: activation.role }),
            sessionId: activation.sessionId,
            skills: skills.map(({ name }) => name),
          });
        }),
      ),
      Effect.andThen(reportStarted(activation, executableVersion)),
    );

/** Both vendor executors over one test runtime, each with its native command table. */
const vendorRegistry = (runtime: ExecutorRuntimeService) =>
  Effect.runSync(
    makeExecutorRegistry([
      {
        ...testRegistration("claude-code", runtime),
        commands: CLAUDE_CODE_COMMANDS,
      },
      { ...testRegistration("codex-cli", runtime), commands: CODEX_COMMANDS },
    ]),
  );

type StopHooks = {
  afterSelect: Effect.Effect<void, NodeRuntimeError>;
};

/** A stop that runs `hooks.afterSelect`, then confirms, and records the Session it stopped. */
const recordStop =
  (hooks: StopHooks, stopped: string[]) =>
  (sessionId: string, confirm: Confirm = Effect.succeed(true)) =>
    hooks.afterSelect.pipe(
      Effect.andThen(confirm),
      Effect.map((confirmed) => {
        if (confirmed) stopped.push(sessionId);
        return true;
      }),
    );

/**
 * A vendor runtime that launches nothing: it reports each Session started and
 * records each launch, stop and wake. A stop selects its activation, runs
 * `hooks.afterSelect`, then confirms, as the scheduler does. Both vendor
 * executors run it with their native command tables, which a Session holds
 * once its reported `executableVersion` reaches the table's.
 */
const makeFakeExecutors = (executableVersion: string) => {
  const launched: Launch[] = [];
  const stopped: string[] = [];
  const woken: string[] = [];
  const hooks: StopHooks = { afterSelect: Effect.void };
  const runtime = {
    activateSession: recordLaunch(launched, executableVersion),
    interruptRunningTurn: () => Effect.die("A child test never interrupts."),
    observeSessions: Effect.succeed([]),
    steerRunningTurn: steerUnsupported,
    stopSession: recordStop(hooks, stopped),
    wakeSession: (sessionId: string) =>
      Effect.sync(() => {
        woken.push(sessionId);
      }),
  };
  return {
    executors: vendorRegistry(runtime),
    hooks,
    launched,
    stopped,
    woken,
  };
};

const fakeWorktree = (
  workspaceId: string,
  parameters: Parameters<SessionWorktreeService["create"]>[0],
) => ({
  baseRef: parameters.worktree.baseRef,
  baseRevision: "e".repeat(40),
  branch: `maia/${workspaceId}`,
  copiedPaths: [],
  sourceWorkspaceId: parameters.workspaceId,
  workerSkills: false,
  workspaceId,
});

const unused = () => Effect.die("A child test never uses this.");

const UNUSED_WORKTREE_OPERATIONS = {
  approveSetup: unused,
  branches: unused,
  checkpoint: unused,
  codeHost: unused,
  diff: unused,
  gitStatus: unused,
  path: unused,
  reviewSetup: unused,
  ship: { commit: unused, push: unused, read: unused },
  snapshot: unused,
  startPreviewServer: unused,
} as const;

/** A worktree service that records the actor of each create and each discard; it yields mid-create, or waits on the command's `holds` entry, so concurrent requests interleave. */
const makeFakeWorktrees = (workspaceId: string) => {
  const created: { actorId?: string; commandId: string }[] = [];
  const discarded: string[] = [];
  const holds = new Map<string, Effect.Effect<void>>();
  const service: SessionWorktreeService = {
    ...UNUSED_WORKTREE_OPERATIONS,
    create: (parameters, actorId) =>
      (holds.get(parameters.commandId) ?? Effect.yieldNow).pipe(
        Effect.map(() => {
          created.push({ actorId, commandId: parameters.commandId });
          return fakeWorktree(workspaceId, parameters);
        }),
      ),
    discard: (discardedId) =>
      Effect.sync(() => {
        discarded.push(discardedId);
      }),
    prepare: () => Effect.succeed({ skills: [] }),
    pruneAfter: Effect.succeed(""),
    pruneDue: Effect.succeed(0),
    runPruning: Effect.never,
  };
  return { created, discarded, holds, service };
};

/** The host's `gh` and the code host read a fixture's pull requests go through, when a test gives them. */
export type FixtureGithub = Required<
  Pick<ControlServices, "codeHostListing" | "githubHost">
> &
  Pick<ControlServices, "prChecks">;

type ProvidedServices = Pick<
  ControlServices,
  | "executors"
  | "headroom"
  | "memoryHeadroom"
  | "pi"
  | "portLeases"
  | "secrets"
  | "sessionWorktrees"
> &
  Partial<FixtureGithub>;

/** The control services over the fake vendor runtime and worktrees, with what each recorded. */
/** What a test may set on the fixture: the vendor version a launch reports, the host's GitHub reads, and the Node's secret store (a memory store that holds every scope when absent). */
export type FixtureOptions = {
  readonly beforeHistoryRead?: Effect.Effect<void, NodeRuntimeError>;
  readonly executableVersion?: string;
  readonly executors?: ExecutorRegistry;
  readonly github?: FixtureGithub;
  readonly memoryHeadroom?: Effect.Effect<void, NodeRuntimeError>;
  readonly pi?: PiManagedRuntimeService;
  readonly secrets?: SecretStoreService;
  /** The Session worktrees' ship steps; a ship fails the test when absent. */
  readonly shipGit?: SessionShipGit;
};

type FakeServicesInput = FixtureOptions & {
  readonly database: NodeDatabaseResource;
  readonly headroom: Effect.Effect<void, NodeRuntimeError>;
  readonly portLeases: NonNullable<ControlServices["portLeases"]>;
  readonly root: string;
  readonly workspaceId: string;
};

/** GitHub requests keep their state beside the fixture's other state, when a test gives the host's reads. */
const githubServices = ({ github, root }: FakeServicesInput) =>
  github === undefined ? {} : { ...github, stateDirectory: root };

const fixtureProvidedServices = (
  input: FakeServicesInput,
  defaults: Pick<
    ProvidedServices,
    "executors" | "secrets" | "sessionWorktrees"
  >,
): ProvidedServices => ({
  ...githubServices(input),
  executors: input.executors ?? defaults.executors,
  headroom: input.headroom,
  ...(input.memoryHeadroom === undefined
    ? {}
    : { memoryHeadroom: input.memoryHeadroom }),
  ...(input.pi === undefined ? {} : { pi: input.pi }),
  portLeases: input.portLeases,
  secrets: defaults.secrets,
  sessionWorktrees: defaults.sessionWorktrees,
});

export const makeFakeServices = (input: FakeServicesInput) => {
  const { executors, ...recorded } = makeFakeExecutors(
    input.executableVersion ?? TEST_HARNESS_VERSION,
  );
  const worktrees = makeFakeWorktrees(input.workspaceId);
  const secrets = input.secrets ?? makeMemorySecretStore();
  const provided = fixtureProvidedServices(input, {
    executors,
    secrets,
    sessionWorktrees:
      input.shipGit === undefined
        ? worktrees.service
        : { ...worktrees.service, ship: input.shipGit },
  });
  const servicesOn = (database: NodeDatabaseResource) =>
    fixtureControlServices(database, input.root, provided);
  return {
    executors: recorded,
    secrets,
    services: servicesOn(historyDatabase(input)),
    servicesOn,
    worktrees: {
      created: worktrees.created,
      discarded: worktrees.discarded,
      holds: worktrees.holds,
    },
  };
};

const historyDatabase = (input: FakeServicesInput): NodeDatabaseResource => ({
  ...input.database,
  listCompletedTurns: (parameters) =>
    (input.beforeHistoryRead ?? Effect.void).pipe(
      Effect.andThen(input.database.listCompletedTurns(parameters)),
    ),
});
