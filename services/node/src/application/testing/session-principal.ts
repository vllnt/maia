import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import {
  type LocalNodeRequestPayload,
  localNodeStatusResultSchema,
  MAIA_PROTOCOL_VERSION,
} from "@maiaos/protocol";
import { Effect, Exit, FileSystem, Scope } from "effect";
import * as HttpClient from "effect/http/HttpClient";
import type * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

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
import {
  makePortLeaseService,
  type PortProbe,
} from "../../port-lease/index.js";
import { RepositoryInspector } from "../../project-workspace/repository/index.js";
import { projectWorkspaceRequestDigest } from "../../project-workspace/storage/index.js";
import type { RoutinePrincipal } from "../../routine/runner/index.js";
import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import { makeSessionCredentialRequestExecutor } from "../../runtime/node-api/request/index.js";
import { unavailableProcessResourceManagerHealth } from "../../runtime/process/resource/index.js";
import { makeSecretUse, type SecretUseService } from "../../secret/index.js";
import type { SecretStoreService } from "../../secret-store/index.js";
import { sessionListReads } from "../../session/application/index.js";
import type {
  SessionShipGit,
  SessionWorktreeService,
} from "../../session/worktree/index.js";
import { makeSessionCredentials } from "../../session-credential/index.js";
import {
  NodeDatabase,
  type NodeDatabaseResource,
} from "../../storage/database/index.js";
import { grantConnectionToProject } from "../../testing/connection-access.js";
import { fixtureControlServices } from "../../testing/control-services.js";
import {
  steerUnsupported,
  testRegistration,
} from "../../testing/executor-registry.js";
import { makeMemorySecretStore } from "../../testing/memory-secret-store.js";
import {
  type ControlServices,
  executeChildSessionCreate,
  executeChildSessionDrive,
  executeLocalControlRequest,
  goalSteer,
  sessionBackgroundServices,
} from "../control-request.js";
import {
  githubRequestServicesOf,
  sendingTurnServices,
} from "../feature-handlers.js";
import {
  executeRoutinePrincipalRequest,
  type RoutineScheduledRequest,
} from "../routine-request.js";
import {
  executeSessionPrincipalRequest,
  type SessionPrincipalServices,
} from "../session-request.js";

const freePorts: PortProbe = {
  free: () => Effect.succeed(true),
  listening: () => Effect.succeed(false),
};

const inspector = RepositoryInspector.of({
  inspect: () => Effect.die("Session principals must not inspect Git."),
  revalidate: () => Effect.void,
});

const registerProject = (database: NodeDatabaseResource, ordinal = 1n) => {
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
  checkpoints: {
    exclusive: <TValue, TError, TContext>(
      _sessionId: string,
      effect: Effect.Effect<TValue, TError, TContext>,
    ) => effect,
    forget: () => Effect.void,
    list: unused,
    review: unused,
    rewind: unused,
    trim: () => Effect.void,
    turn: () => Effect.void,
    undo: unused,
  },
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
type FixtureOptions = {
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

const makeFakeServices = (input: FakeServicesInput) => {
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

const status = localNodeStatusResultSchema.parse({
  instanceId: "instance_s18",
  lifecycle: "ready",
  method: "node.status",
  pid: 1,
  processResources: unavailableProcessResourceManagerHealth,
  profile: "test",
  startedAt: "2026-10-02T12:00:00.000Z",
  storage: {
    integrity: "ok",
    journalMode: "wal",
    schemaTag: "maia.node-storage/v1",
    schemaVersion: 1,
  },
});

const acquireDatabase = (root: string) =>
  Effect.gen(function* () {
    const store = yield* NodeDatabase;
    return yield* Effect.acquireRelease(
      store.acquire({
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
      }),
      (value) => value.release.pipe(Effect.orDie),
    );
  });

const acquireRoot = Effect.acquireRelease(
  Effect.sync(() => mkdtempSync(join(tmpdir(), "maia-s18-"))),
  (path) =>
    Effect.sync(() => {
      rmSync(path, { force: true, recursive: true });
    }),
);

const acquireRaw = (root: string) =>
  Effect.acquireRelease(
    Effect.sync(() => new DatabaseSync(join(root, "maia.sqlite"))),
    (value) =>
      Effect.sync(() => {
        value.close();
      }),
  );

const makeTestLeases = (database: NodeDatabaseResource) =>
  makePortLeaseService({
    probe: freePorts,
    range: { end: 41_099, start: 41_000 },
    store: database.makePortLeaseStore("instance_s18"),
  });

/** Credentials that resolve for the Sessions `run` marks as holding a runtime. */
const makeTestCredentials = (database: NodeDatabaseResource, root: string) =>
  Effect.gen(function* () {
    const active = new Set<string>();
    const credentials = yield* makeSessionCredentials(database, {
      activeSessions: Effect.sync(() => new Set(active)),
      files: yield* FileSystem.FileSystem.pipe(
        Effect.provide(NodeFileSystem.layer),
      ),
      nodePrivateRoot: join(root, "state"),
    });
    return { active, credentials };
  });

type Credentials = Effect.Success<ReturnType<typeof makeSessionCredentials>>;

type ExecutorInput = {
  readonly credentials: Credentials;
  readonly database: NodeDatabaseResource;
  readonly portLeases: NonNullable<ControlServices["portLeases"]>;
  readonly secretUse: SecretUseService;
  readonly services: ControlServices;
};

const optionalGithub = (services: ControlServices) => {
  const github = githubRequestServicesOf(services);
  return github === undefined ? {} : { github };
};

/** The Node API's fork and switch proposals, over these services. */
const successorProposals = (
  input: ExecutorInput,
): Pick<
  SessionPrincipalServices,
  "postToInbox" | "previewSuccessor" | "propose"
> => ({
  postToInbox: input.database.inbox.post,
  previewSuccessor: (request) =>
    executeLocalControlRequest(input.services, request, {
      commandId: request.parameters.commandId,
    }).pipe(Effect.provideService(RepositoryInspector, inspector)),
  propose: input.database.inbox.propose,
});

/** A Session's secret request cards and uses, and the fixture's store when it has one. */
const secretRequests = (
  input: ExecutorInput,
): Pick<
  SessionPrincipalServices,
  "secretRecords" | "secretStore" | "secretUse"
> => ({
  secretRecords: input.database.secretRecords,
  secretUse: input.secretUse,
  ...(input.services.secrets === undefined
    ? {}
    : { secretStore: input.services.secrets }),
});

/** A Session's lineage, subtree and tool selection, as the Node reads them. */
const lineageReads = (database: NodeDatabaseResource) => ({
  readLineage: database.readSessionLineage,
  readSubtree: database.readSessionSubtree,
  readToolSelection: database.readSessionWorkerToolSelection,
});

/** Creating and driving a child Session, against the test repository inspector. */
const childDrivers = (
  input: ExecutorInput,
): Pick<SessionPrincipalServices, "createChild" | "driveChild"> => ({
  createChild: (child, creator) =>
    executeChildSessionCreate(input.services, child, creator).pipe(
      Effect.provideService(RepositoryInspector, inspector),
    ),
  driveChild: (child, actorId) =>
    executeChildSessionDrive(input.services, child, actorId).pipe(
      Effect.provideService(RepositoryInspector, inspector),
    ),
});

const principalServices = (input: ExecutorInput): SessionPrincipalServices => ({
  ...optionalGithub(input.services),
  approvals: input.database.approvals,
  background: sessionBackgroundServices(input.services),
  board: input.database.board,
  capsAdmitChild: input.database.capsAdmitChildOf,
  ...childDrivers(input),
  goals: input.database,
  mailbox: input.database,
  pages: input.database,
  portLeases: input.portLeases,
  ...successorProposals(input),
  ...lineageReads(input.database),
  readRoutines: input.database.executeRoutineRequest,
  searchProjectKnowledge: input.database.searchProjectKnowledge,
  searchSessions: input.database.searchSessions,
  triggers: input.database,
  ...secretRequests(input),
  sessions: sessionListReads(input.database),
  showProjectGuard: input.database.showProjectGuard,
  showSession: input.database.showSession,
  showTurn: input.database.showTurn,
  steerGoal: goalSteer(input.services),
});

/** The requests a Session's secret use sent, each answered with an empty 200 and nothing sent anywhere. */
const fakeSecretHttp = () => {
  const seen: HttpClientRequest.HttpClientRequest[] = [];
  const client = HttpClient.make((request) => {
    seen.push(request);
    return Effect.succeed(
      HttpClientResponse.fromWeb(request, new Response("ok")),
    );
  });
  return { client, seen };
};

/**
 * The Session credentials over the fixture's database, and the Node's secret
 * use over its store, sending through the fake client.
 */
const fixtureAccess = (
  database: NodeDatabaseResource,
  root: string,
  store: SecretStoreService,
) =>
  Effect.gen(function* () {
    const { active, credentials } = yield* makeTestCredentials(database, root);
    yield* credentials.publishOrigin("http://127.0.0.1:41999");
    const { client, seen } = fakeSecretHttp();
    const secretUse = yield* makeSecretUse({
      client,
      records: database.secretRecords,
      store,
    });
    return { active, credentials, secretHttp: seen, secretUse };
  });

/** The executor the Node API runs for a Session credential, over these services. */
const sessionExecutor = (input: ExecutorInput) =>
  makeSessionCredentialRequestExecutor({
    execute: (principal, request) =>
      executeSessionPrincipalRequest(
        principalServices(input),
        principal,
        request,
      ),
    resolve: input.credentials.resolve,
    status: () => Effect.succeed(status),
  });

type HelperInput = {
  readonly active: Set<string>;
  readonly credentials: Credentials;
  readonly execute: ReturnType<typeof sessionExecutor>;
  readonly raw: DatabaseSync;
};

const asSession =
  (input: HelperInput) =>
  (credential: Uint8Array, payload: LocalNodeRequestPayload) =>
    input
      .execute(
        {
          kind: "request",
          messageId: `request_s18_${randomBytes(8).toString("hex")}`,
          payload,
          protocolVersion: MAIA_PROTOCOL_VERSION,
        },
        Buffer.from(credential),
      )
      .pipe(Effect.map((outcome) => outcome.response.payload));

const sessionHelpers = (input: HelperInput) => ({
  asSession: asSession(input),
  /** Lets the Session's credential resolve, for a Session a real start already moved to `running`. */
  hold: (sessionId: string) => {
    input.active.add(sessionId);
  },
  /** A launch in its own scope; `end` closes it as the runtime's end would. */
  launch: (sessionId: string) =>
    Effect.gen(function* () {
      const scope = yield* Scope.make();
      const launched = yield* input.credentials
        .launchCredential(sessionId)
        .pipe(Scope.provide(scope));
      return {
        credential: Buffer.from(
          readFileSync(launched.credentialFile, "utf8").trim(),
          "base64url",
        ),
        credentialFile: launched.credentialFile,
        end: Scope.close(scope, Exit.void),
      };
    }),
  run: (sessionId: string) => {
    input.active.add(sessionId);
    input.raw
      .prepare(
        "UPDATE sessions SET state = 'running', revision = revision + 1 WHERE session_id = ?",
      )
      .run(sessionId);
  },
});

/** The operator's `connection.create` for one executor's test account. */
const createConnection = (
  database: NodeDatabaseResource,
  executor: "claude-code" | "codex-cli",
  maxConcurrentSessions: number,
) => {
  const claude = executor === "claude-code";
  return database.executeConnectionRequest("actor_local_user", {
    method: "connection.create",
    parameters: {
      commandId: `command_s18_connection${claude ? "_claude" : ""}`,
      configRootKind: "maia-managed",
      executor,
      maxConcurrentSessions,
      name: claude ? "claude" : "coder",
    },
  });
};

/** Creates an executor Connection (Codex unless told otherwise) with a Session cap and, unless told otherwise, grants it to the fixture's Project. */
const connectionHelper =
  (database: NodeDatabaseResource, projectId: string) =>
  (
    maxConcurrentSessions: number,
    {
      executor = "codex-cli",
      granted = true,
    }: {
      readonly executor?: "claude-code" | "codex-cli";
      readonly granted?: boolean;
    } = {},
  ) =>
    Effect.gen(function* () {
      const result = yield* createConnection(
        database,
        executor,
        maxConcurrentSessions,
      );
      const connectionId =
        "connection" in result ? result.connection.connectionId : "";
      if (granted)
        yield* grantConnectionToProject(database, {
          actorId: "actor_local_user",
          connectionId,
          projectId,
        });
      return connectionId;
    });

/** What the operator does: dispatch control requests, run a routine's scheduled request and create an executor Connection. */
const operatorHelpers = (
  database: NodeDatabaseResource,
  services: ControlServices,
  projectId: string,
) => ({
  asRoutine: (principal: RoutinePrincipal, request: RoutineScheduledRequest) =>
    executeRoutinePrincipalRequest(services, principal, request).pipe(
      Effect.provideService(RepositoryInspector, inspector),
    ),
  connection: connectionHelper(database, projectId),
  operator: (request: Parameters<typeof executeLocalControlRequest>[1]) =>
    executeLocalControlRequest(services, request, "correlation_s18").pipe(
      Effect.provideService(RepositoryInspector, inspector),
    ),
});

/** A second Node database over a copy of the file taken now, in the caller's scope. */
const restartFrom = (raw: DatabaseSync, root: string) =>
  Effect.gen(function* () {
    const copy = join(root, "restarted");
    yield* Effect.sync(() => {
      mkdirSync(copy);
      raw.exec(`VACUUM INTO '${join(copy, "maia.sqlite")}'`);
    });
    return yield* acquireDatabase(copy);
  }).pipe(Effect.provide(NodeDatabase.layer));

const acquirePrincipalContext = Effect.gen(function* () {
  const root = yield* acquireRoot;
  const database = yield* acquireDatabase(root);
  const raw = yield* acquireRaw(root);
  const registered = yield* registerProject(database);
  const portLeases = yield* makeTestLeases(database);
  return {
    database,
    portLeases,
    projectId: registered.project.id,
    raw,
    root,
    workspaceId: registered.workspace.id,
  };
});

const fixtureTurnServices =
  (servicesOn: (database: NodeDatabaseResource) => ControlServices) =>
  (database: NodeDatabaseResource) =>
    sendingTurnServices(servicesOn(database)).pipe(
      Effect.provideService(RepositoryInspector, inspector),
    );

/**
 * A real Node database, credentials and lease service, with the operator's
 * control dispatch and the Session executor the Node API uses. `run` moves
 * a Session to `running` the way its launch would, on a second connection.
 * `executors` records the Sessions the fake vendor runtime launched (with
 * their role and injected Skills), stopped and woke; each launch reports
 * `executableVersion`. `restart` opens a second Node database over a copy of
 * this one's file, as the Node reads it after a restart.
 */
export const sessionPrincipalFixtureWithHeadroom = (
  headroom: Effect.Effect<void, NodeRuntimeError>,
  options: FixtureOptions = {},
) =>
  Effect.gen(function* () {
    const context = yield* acquirePrincipalContext;
    const { database, projectId, raw, root } = context;
    const { executors, secrets, services, servicesOn, worktrees } =
      makeFakeServices({
        ...context,
        ...options,
        headroom,
      });
    const access = yield* fixtureAccess(database, root, secrets);
    const execute = sessionExecutor({ ...context, ...access, services });
    return {
      ...sessionHelpers({ ...access, execute, raw }),
      ...operatorHelpers(database, services, projectId),
      ...context,
      credentials: access.credentials,
      executors,
      restart: restartFrom(raw, root),
      secretHttp: access.secretHttp,
      secrets,
      sessionExecutor: execute,
      turnsOn: fixtureTurnServices(servicesOn),
      worktrees,
    };
  }).pipe(Effect.provide(NodeDatabase.layer));

export const sessionPrincipalFixture = sessionPrincipalFixtureWithHeadroom(
  Effect.void,
);
