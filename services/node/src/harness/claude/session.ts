import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";

import type {
  Options,
  Query,
  SDKUserMessage,
  SpawnOptions,
} from "@anthropic-ai/claude-agent-sdk";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import type { Connection, ConnectionUsage } from "@maiaos/protocol";
import {
  DateTime,
  Deferred,
  Effect,
  FiberSet,
  FileSystem,
  Option,
  type Scope,
  Stream,
} from "effect";

import {
  readClaudeEndpointLaunch,
  readCliConfigFile,
} from "../../connection/system/index.js";
import { mcpServerToolPrefix } from "../../mcp-servers/index.js";
import {
  HOST_INSTRUCTION_FILES,
  readRepositoryInstructions,
  WORKER_INSTRUCTION_FILES,
} from "../../repository-files/index.js";
import {
  makeNodeRuntimeError,
  makeProcessExitError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import type { ProcessResourceManagerService } from "../../runtime/process/resource/contract/index.js";
import {
  sessionTemporaryFolders,
  sessionTemporaryRoot,
} from "../../runtime/session-temporary/index.js";
import { confirmLaunchDirectory } from "../../runtime/start-directory/index.js";
import type { SecretStoreService } from "../../secret-store/index.js";
import type { SessionItemSink } from "../../session/stream/index.js";
import {
  type ActivationPreparation,
  type BackgroundJobSink,
  type ConversationAttachment,
  conversationProcessUsage,
  type ConversationPromptRun,
  type ConversationTurnSettings,
  type ConversationWakeSink,
  type ExecutorEffort,
  type ExecutorSessionActivationInput,
  type SessionConversation,
  type TurnSignalSink,
  type WorkerApprovalOutcome,
  type WorkerApprovals,
} from "../conversation/index.js";
import { type GatewayLaunch, resolveGatewayLaunch } from "../gateway/index.js";
import { hostAuthorityEnvironment } from "../host-authority/index.js";
import type { ExecutorHost } from "../sandbox-host/index.js";
import {
  type CheckedFolder,
  denialSpellings,
  nativeRealpath,
  reachesDenial,
  requireFoldersUnchanged,
  requireWorkerOutsideDenials,
} from "../worker-folders/index.js";
import {
  prepareWorkerMcp,
  WORKER_MCP_SERVER,
  WORKER_MCP_TOOLS,
  type WorkerCli,
  type WorkerMcpCredential,
  type WorkerMcpLaunch,
} from "../worker-mcp/index.js";

import { ClaudeItemStream, type SandboxRaceNote } from "./items.js";
import { ClaudeProcessBridge } from "./process-bridge.js";
import {
  type ClaudeProcessDiagnostics,
  connectClaudeProcess,
  failClaudeInitialization,
} from "./process-connection.js";
import { claudeTurnMessageId } from "./prompt-queue.js";
import {
  type ExecutableVersionReader,
  type ProcEnvironDecision,
  procEnvironMitigation,
} from "./sandbox/index.js";
import {
  claudeEffort,
  claudeEndpointSettings,
  claudeHostOptions,
  claudeLaunchEnvironment,
  claudeSessionConfigDirectory,
  claudeSessionEnvironment,
  claudeSessionLaunchRequest,
  claudeSessionOptions,
  claudeSessionSettingsFile,
  claudeSessionTemporaryDirectory,
  type ClaudeSettingsFile,
  type ClaudeWorkerEndpoint,
  type ClaudeWorkerPlugin,
  claudeWorkerPlugin,
  hostPermissionValid,
  launchDirectory,
  reopensConversation,
  requireExpectedClaudeHostSpawn,
  requireExpectedClaudeSpawn,
  requireSandboxSocketRoom,
} from "./session-launch.js";
import { type ClaudeApprovals, ClaudeTurns } from "./turns.js";
import { claudeUsageFromResponse } from "./usage.js";

/** The wire value that restores the model default. */
const defaultEffort = Option.getOrNull(Option.none());

/** The Agent SDK's `query`, injectable so tests drive a scripted Claude. */
export type ClaudeQueryFunction = (input: {
  readonly options: Options;
  readonly prompt: AsyncIterable<SDKUserMessage>;
}) => Query;

export type ClaudeExecutorDependencies = {
  /**
   * Where a coding worker's calls outside its worktree and its questions
   * wait for a person; without it, Maia denies both.
   */
  readonly approvals?: WorkerApprovals;
  readonly environment: Readonly<NodeJS.ProcessEnv>;
  /**
   * What `--version` prints for the approved binary; a coding launch
   * reads it to decide the sandbox's proc mitigation. Without it, or on a
   * failed read, the sandbox keeps its plain settings.
   */
  readonly executableVersion?: ExecutableVersionReader;
  /**
   * What a Linux host gives the vendor's own sandbox; Session creation
   * refuses up front when it lacks a prerequisite. Absent elsewhere.
   */
  readonly executorHost?: Effect.Effect<ExecutorHost | undefined>;
  /**
   * The host files the sandbox's proc mitigation reads: the kernel banner
   * and the administrator's Claude policy. The Node's own file system when
   * absent.
   */
  readonly hostFiles?: FileSystem.FileSystem;
  /** Ports the Session leases at launch; it never fails a launch. */
  readonly leasedPorts?: (
    sessionId: string,
  ) => Effect.Effect<readonly number[]>;
  readonly maiaVersion: string;
  readonly manager: ProcessResourceManagerService;
  /**
   * The Node's private state, where `cli-config` workers' settings files
   * lie; the executor sweeps the ones a crash left when it starts.
   */
  readonly nodePrivateRoot?: string;
  /** The Node's platform; `process.platform` when omitted. */
  readonly platform?: NodeJS.Platform;
  readonly query: ClaudeQueryFunction;
  readonly readConnection: (
    connectionId: string,
  ) => Effect.Effect<Connection, NodeRuntimeError>;
  /** Paths every Session tree must not read: the runtime directory and auth file. */
  readonly readDenials?: readonly string[];
  readonly recordLimit: (input: {
    readonly connectionId: string;
    readonly limitedUntil: string;
  }) => Effect.Effect<void, NodeRuntimeError>;
  /** Stores the account's plan usage; absent where the Node keeps none. */
  readonly recordUsage?: (
    connectionId: string,
    usage: ConnectionUsage,
  ) => Effect.Effect<void, NodeRuntimeError>;
  readonly resolveExecutable: () => Effect.Effect<
    { readonly executable: string; readonly executableSha256?: string },
    NodeRuntimeError
  >;
  /** Where a launch finds a gateway Connection's key; a gateway Session fails closed without it. */
  readonly secrets?: SecretStoreService;
  /**
   * The Session-bound credential a launch mints, as the file its worker MCP
   * server reads and the Node's origin; a failure fails the launch, so no
   * Session starts without its own.
   */
  readonly sessionCredential?: (
    sessionId: string,
  ) => Effect.Effect<WorkerMcpCredential, NodeRuntimeError, Scope.Scope>;
  /** This Node's own runtime and CLI bundle, which its worker MCP server runs. */
  readonly workerCli?: WorkerCli;
};

type OpenInput = {
  readonly activation: ExecutorSessionActivationInput;
  /** Where the conversation reports the background jobs Claude runs past a turn. */
  readonly background?: BackgroundJobSink;
  readonly dependencies: ClaudeExecutorDependencies;
  /** Where the conversation reports its items, when the Node streams them. */
  readonly items?: SessionItemSink;
  /** What this launch's preparation injected, such as worker Skills. */
  readonly preparation?: ActivationPreparation;
  /** Where the conversation reports what Claude says about the running turn. */
  readonly signals?: TurnSignalSink;
  /** Where the conversation reports a loop Claude started on its own after its background work ended. */
  readonly wakes?: ConversationWakeSink;
  /** A sandboxed worker's folders where the Node checked them; the activation then names these. */
  readonly workerFolders?: readonly CheckedFolder[];
};

const INITIALIZE_TIMEOUT = "60 seconds";

const realpath = nativeRealpath;

const fileSystem = FileSystem.FileSystem.pipe(
  Effect.provide(NodeFileSystem.layer),
);

/**
 * A link whose target does not resolve: an edit through it would land
 * wherever the link points, so the guard refuses it.
 */
const danglingLink = (files: FileSystem.FileSystem, path: string) =>
  files.readLink(path).pipe(
    Effect.map(() => realpath(path) === undefined),
    Effect.orElseSucceed(() => false),
  );

/**
 * A file with another hard link, such as a package-store file under
 * `node_modules`, shares its content with a path outside the worktree.
 */
const hardLinked = (files: FileSystem.FileSystem, path: string) =>
  files.stat(path).pipe(
    Effect.map(
      (info) =>
        info.type === "File" && Option.getOrElse(info.nlink, () => 1) > 1,
    ),
    Effect.orElseSucceed(() => false),
  );

export const unsafeLinkIn =
  (files: FileSystem.FileSystem) =>
  (paths: readonly string[]): Effect.Effect<boolean> =>
    Effect.forEach(paths, (path) => danglingLink(files, path)).pipe(
      Effect.map((dangling) => dangling.some(Boolean)),
      Effect.flatMap((dangling) => {
        const target = paths.at(-1);
        return dangling || target === undefined
          ? Effect.succeed(dangling)
          : hardLinked(files, target);
      }),
    );

const privateDirectory = (path: string) =>
  Effect.tryPromise({
    catch: () =>
      makeNodeRuntimeError(
        "storage_failed",
        "The Claude Session directory could not be prepared.",
      ),
    try: () => mkdir(path, { mode: 0o700, recursive: true }),
  });

/**
 * Readies one folder the way the runtime directory gets it: a real directory
 * of this user, never a link, mode 0700.
 */
const privateFolder = (files: FileSystem.FileSystem, folder: string) =>
  Effect.gen(function* () {
    yield* files.makeDirectory(folder, { mode: 0o700, recursive: true });
    const linked = yield* files.readLink(folder).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );
    const info = yield* files.stat(folder);
    const owner = Option.getOrUndefined(info.uid);
    if (
      linked ||
      info.type !== "Directory" ||
      (owner !== undefined && owner !== process.getuid?.())
    )
      return yield* Effect.fail(new TypeError("Not a private directory."));
    yield* files.chmod(folder, 0o700);
  });

/**
 * The Session's temporary folder and the folders above it, the short
 * per-user fallback folder included: each must be a private folder of this
 * user, so a folder another user made first fails the launch and says where.
 */
const sessionTemporaryFolder = (activation: OpenInput["activation"]) =>
  fileSystem.pipe(
    Effect.flatMap((files) =>
      Effect.forEach(sessionTemporaryFolders(activation), (folder) =>
        privateFolder(files, folder).pipe(
          Effect.mapError(() =>
            makeNodeRuntimeError(
              "storage_failed",
              `The Session's temporary folder could not be prepared: ${folder} must be a folder of this user, not a link, with mode 0700.`,
            ),
          ),
        ),
      ),
    ),
  );

/** A level Claude Code does not define fails the launch and never maps to another. */
const requireClaudeEffort = (effort: ExecutorEffort | undefined) =>
  effort === undefined || claudeEffort(effort) !== undefined
    ? Effect.void
    : Effect.fail(
        makeNodeRuntimeError(
          "configuration_invalid",
          `Claude Code does not support effort '${effort}'.`,
        ),
      );

/** Refuses, before Claude starts, an effort it lacks or sandbox sockets that cannot fit. */
const requireLaunchable = (input: OpenInput) =>
  requireClaudeEffort(input.activation.executor.effort).pipe(
    Effect.andThen(
      requireSandboxSocketRoom(
        input.activation,
        input.dependencies.platform ?? process.platform,
      ),
    ),
  );

/**
 * A host-authority Session uses a Claude Code account, never a gateway: no gateway, no
 * gateway key read, no Session temp folder. It runs on the user's own Claude
 * configuration, so it takes no Maia-managed account folder.
 */
const hostConnection = Effect.fn("ClaudeSession.hostConnection")(function* (
  input: OpenInput,
  connection: Connection,
) {
  yield* requireClaudeEffort(input.activation.executor.effort);
  if (!hostPermissionValid(input.activation))
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "configuration_invalid",
        "The Session's permission mode is not one Claude Code defines.",
      ),
    );
  if (connection.configRoot.kind === "maia-managed")
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "configuration_invalid",
        "A host-authority Session runs on the user's own Claude configuration; use a system-default Connection.",
      ),
    );
  return { connection };
});

/** The config folder Maia owns for the Session, if any. */
const configFolder = (
  input: OpenInput,
  connection: Connection,
  gateway: GatewayLaunch | undefined,
): string | undefined => {
  if (gateway !== undefined)
    return claudeSessionConfigDirectory(input.activation);
  return connection.configRoot.kind === "maia-managed"
    ? connection.configRoot.path
    : undefined;
};

/** The Session's temporary folder, and its config folder where Maia owns one. */
const prepareSessionFolders = (
  input: OpenInput,
  connection: Connection,
  gateway: GatewayLaunch | undefined,
) => {
  const config = configFolder(input, connection, gateway);
  return sessionTemporaryFolder(input.activation).pipe(
    Effect.andThen(
      config === undefined
        ? Effect.void
        : Effect.asVoid(privateDirectory(config)),
    ),
  );
};

const endpointRefused = (connection: Connection, reason: string) =>
  makeNodeRuntimeError(
    "configuration_invalid",
    `The Claude Code account '${connection.name}' reaches its endpoint through the CLI's own settings, and ${reason}. Run 'maia setup' again to record the CLI as it is configured now.`,
  );

/**
 * The user's `$HOME/.claude/settings.json`, the file setup read, under the
 * rule setup read it by: a regular file of at most 1 MiB (`readCliConfigFile`).
 * A Maia-managed account has none.
 */
const userClaudeSettings = (input: OpenInput, connection: Connection) => {
  const home = input.dependencies.environment.HOME;
  if (connection.configRoot.kind !== "system-default" || home === undefined)
    return Effect.fail(
      endpointRefused(connection, "the Node has no user Claude folder"),
    );
  const path = join(home, ".claude", "settings.json");
  return readCliConfigFile(path).pipe(
    Effect.mapError(() =>
      endpointRefused(connection, "Maia cannot read its settings file"),
    ),
    Effect.flatMap(
      Option.match({
        onNone: () =>
          Effect.fail(
            endpointRefused(
              connection,
              "its settings file is not a regular file of at most 1 MiB",
            ),
          ),
        onSome: Effect.succeed,
      }),
    ),
  );
};

/**
 * The canonical base URL and helper the settings name, read by the rule
 * setup read them by (`readClaudeEndpointLaunch`, which applies
 * `isEndpointBaseUrl`), on the host setup recorded. A base URL the rule
 * refuses (http to a host other than loopback, which covers https turned to
 * http on the recorded host, credentials, a query, a fragment, over 2048 or
 * non-printable characters), a missing helper or another host fails.
 */
const endpointIn = (
  connection: Connection,
  host: string,
  settings: string,
): Effect.Effect<ClaudeWorkerEndpoint, NodeRuntimeError> => {
  const endpoint = readClaudeEndpointLaunch(settings);
  if (endpoint === undefined)
    return Effect.fail(
      endpointRefused(
        connection,
        "its settings no longer name a key helper and a base URL that is https, or http to a loopback host, without credentials, query or fragment",
      ),
    );
  return endpoint.host === host
    ? Effect.succeed({
        apiKeyHelper: endpoint.apiKeyHelper,
        baseUrl: endpoint.baseUrl,
      })
    : Effect.fail(
        endpointRefused(
          connection,
          "its settings now name another host than the one setup recorded",
        ),
      );
};

/**
 * An account that reaches its endpoint through the CLI's own settings: the
 * worker profile still loads no settings source, so this launch takes the
 * base URL and key helper from the user's settings and nothing else. A file
 * Maia cannot read or decode, a missing helper or another host than the one
 * setup recorded fails closed. Maia never runs the helper and never stores,
 * logs or reports either value.
 */
const workerEndpoint = (
  input: OpenInput,
  connection: Connection,
): Effect.Effect<ClaudeWorkerEndpoint | undefined, NodeRuntimeError> => {
  const recorded = connection.endpoint;
  return recorded === undefined
    ? Effect.undefined
    : userClaudeSettings(input, connection).pipe(
        Effect.flatMap((settings) =>
          endpointIn(connection, recorded.host, settings),
        ),
      );
};

/** A Session's account: the Connection, with its CLI endpoint and gateway where it has them. */
type ClaudeAccount = {
  readonly connection: Connection;
  readonly endpoint?: ClaudeWorkerEndpoint;
  readonly gateway?: GatewayLaunch;
};

const workerAccount = (
  connection: Connection,
  endpoint: ClaudeWorkerEndpoint | undefined,
  gateway: GatewayLaunch | undefined,
): ClaudeAccount => ({
  connection,
  ...(endpoint === undefined ? {} : { endpoint }),
  ...(gateway === undefined ? {} : { gateway }),
});

/**
 * The Session's Claude Code account, or its gateway with the key read for
 * this launch. A disabled Connection, of either kind, fails closed.
 */
const requireClaudeConnection = Effect.fn("ClaudeSession.requireConnection")(
  function* (input: OpenInput) {
    const connection = yield* input.dependencies.readConnection(
      input.activation.executor.connectionId,
    );
    const host = input.activation.hostAuthority !== undefined;
    if (
      (connection.executor !== "claude-code" &&
        (host || connection.executor !== "gateway")) ||
      connection.state !== "enabled"
    )
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "configuration_invalid",
          "The Session's Claude Code connection is not enabled.",
        ),
      );
    if (host) return yield* hostConnection(input, connection);
    const endpoint = yield* workerEndpoint(input, connection);
    yield* requireLaunchable(input);
    const gateway = yield* resolveGatewayLaunch(
      input.dependencies.secrets,
      connection,
      input.activation.executor.model,
    );
    yield* prepareSessionFolders(input, connection, gateway);
    return workerAccount(connection, endpoint, gateway);
  },
);

const sessionUuidFor = (activation: ExecutorSessionActivationInput): string =>
  activation.request.kind === "resume"
    ? activation.request.runtimeThreadId
    : randomUUID();

type Started = {
  readonly bridge: ClaudeProcessBridge;
  readonly connection: Connection;
  /** Set for a gateway Session: no subscription, no vendor usage or limits. */
  readonly gateway?: GatewayLaunch;
  readonly query: Query;
  readonly sessionUuid: string;
  readonly turns: ClaudeTurns;
};

/** Maia's planned variables, with `MAIA_PORTS` when the Session already leases ports. */
const plannedEnvironment = Effect.fn("ClaudeSession.plannedEnvironment")(
  function* (
    input: OpenInput,
    connection: Connection,
    gateway: GatewayLaunch | undefined,
  ) {
    const leasedPorts = yield* input.dependencies.leasedPorts?.(
      input.activation.sessionId,
    ) ?? Effect.succeed([]);
    return claudeSessionEnvironment({
      activation: input.activation,
      base: input.dependencies.environment,
      clientApp: `maia/${input.dependencies.maiaVersion}`,
      connection,
      ...(gateway === undefined ? {} : { gateway }),
      leasedPorts,
    });
  },
);

type QueryLaunch = {
  readonly approvals?: ClaudeApprovals;
  readonly bridge: ClaudeProcessBridge;
  readonly environment: Record<string, string>;
  readonly executable: string;
  readonly files: FileSystem.FileSystem;
  /** Set for a gateway Session, which names its model in the environment. */
  readonly gateway?: GatewayLaunch;
  /** Whether the coding sandbox re-allows the per-process environment files. */
  readonly procEnvironMitigation?: boolean;
  /** The read denials as named and where they lie. */
  readonly readDenials: readonly string[];
  /** The repository's own instruction files, which Claude does not load under Maia. */
  readonly repositoryInstructions?: string;
  readonly sessionUuid: string;
  /** The settings file Maia wrote for a worker on a `cli-config` account. */
  readonly settingsFile?: string;
  /** The root of every Session's temporary folder, as named and where it lies. */
  readonly temporaryRoots?: readonly string[];
  readonly turns: ClaudeTurns;
  readonly workerMcp?: WorkerMcpLaunch;
};

/**
 * The read denials as named and where they lie, through the nearest folder
 * that exists for one not created yet, so a link in either path cannot
 * route a read around them. A denial the Node cannot locate fails the
 * launch.
 */
const deniedLocations = denialSpellings;

const withPlugin = (workerPlugin: ClaudeWorkerPlugin | undefined) =>
  workerPlugin === undefined ? {} : { workerPlugin };

/** The MCP tools the guard admits: Maia's worker tools, and every tool of each selected server. */
const mcpToolNames = (
  activation: OpenInput["activation"],
  workerMcp: undefined | WorkerMcpLaunch,
) => ({
  mcpServerTools: (activation.executor.mcpServers ?? []).map(({ name }) =>
    mcpServerToolPrefix(name),
  ),
  mcpTools:
    workerMcp === undefined
      ? []
      : WORKER_MCP_TOOLS.map((name) => `mcp__${WORKER_MCP_SERVER}__${name}`),
});

/** How the guard locates paths: on the host, as the Session's platform reads them. */
const resolverOf = (platform: NodeJS.Platform | undefined) =>
  platform === undefined ? {} : { platform };

/**
 * Maia's worker profile around the planned environment and the bridge's
 * spawner, with the Skills Maia injected for the guard and the Skill tool.
 */
const queryOptions = (
  { activation, dependencies }: OpenInput,
  { approvals, bridge, files, turns, ...launch }: QueryLaunch,
  workerPlugin: ClaudeWorkerPlugin | undefined,
) => {
  const resolver = resolverOf(dependencies.platform);
  return claudeSessionOptions({
    ...launch,
    activation,
    canUseTool: turns.permissionPrompt(),
    guard: turns.guard({
      access: activation.access,
      ...(approvals === undefined ? {} : { approvals }),
      denialReach: (path, denials) => reachesDenial(path, denials, resolver),
      launchDirectory: launchDirectory(activation),
      ...mcpToolNames(activation, launch.workerMcp),
      readDenials: launch.readDenials,
      resolver,
      skills: workerPlugin?.skills ?? [],
      unsafeLink: unsafeLinkIn(files),
      worktree:
        realpath(activation.workingDirectory) ?? activation.workingDirectory,
    }),
    questions: approvals !== undefined,
    spawn: (request) => bridge.capture(request),
    ...withPlugin(workerPlugin),
  });
};

/** The SDK's options: Maia's worker profile, or the user's own for a host Session. */
const optionsFor = (
  input: OpenInput,
  launch: QueryLaunch,
  workerPlugin: ClaudeWorkerPlugin | undefined,
) =>
  input.activation.hostAuthority === undefined
    ? queryOptions(input, launch, workerPlugin)
    : claudeHostOptions({
        activation: input.activation,
        canUseTool: launch.turns.permissionPrompt(launch.approvals),
        environment: launch.environment,
        executable: launch.executable,
        ...(workerPlugin === undefined ? {} : { plugin: workerPlugin }),
        ...(launch.repositoryInstructions === undefined
          ? {}
          : { repositoryInstructions: launch.repositoryInstructions }),
        sessionUuid: launch.sessionUuid,
        spawn: (request) => launch.bridge.capture(request),
        ...withMcp(launch.workerMcp),
      });

/**
 * A hold for a person, in the Session's scope, for a coding worker or a
 * host-authority Session (it has no worktree, so its access reads "read").
 * A stop, or Claude abandoning the call, interrupts the wait, which denies.
 */
const personApprovals = Effect.fn("ClaudeSession.personApprovals")(function* (
  input: OpenInput,
) {
  const approvals = input.dependencies.approvals;
  const { access, hostAuthority, sessionId, workspaceId } = input.activation;
  if (
    approvals === undefined ||
    (access !== "write" && hostAuthority === undefined)
  )
    return;
  const run = yield* FiberSet.makeRuntimePromise<
    never,
    WorkerApprovalOutcome,
    never
  >();
  return {
    ask: (request, signal) =>
      run(approvals.ask(request, input.items), { signal }),
    sessionId,
    workspaceId,
  } satisfies ClaudeApprovals;
});

const workerPluginFor = (input: OpenInput, files: FileSystem.FileSystem) =>
  claudeWorkerPlugin(files, input.preparation, {
    host: input.activation.hostAuthority !== undefined,
    nodePrivateRoot: input.activation.nodePrivateRoot,
    sessionId: input.activation.sessionId,
  });

/** What a coding Session says when its sandbox hits the `/proc` race: that the mitigation narrowed the race without removing it, or why Maia withheld it. */
const sandboxRaceNote = (
  decision: ProcEnvironDecision,
): SandboxRaceNote | undefined => {
  if (decision.applies) return { kind: "narrowed" };
  return decision.withheld === undefined
    ? undefined
    : { kind: "withheld", reason: decision.withheld };
};

const turnsFor = (input: OpenInput, raceNote?: SandboxRaceNote) =>
  new ClaudeTurns(
    input.items === undefined
      ? undefined
      : new ClaudeItemStream(
          input.items,
          input.activation.executor.model,
          raceNote,
        ),
    input.signals,
    { background: input.background, wakes: input.wakes },
  );

const withMcp = (workerMcp: undefined | WorkerMcpLaunch) =>
  workerMcp === undefined ? {} : { workerMcp };

/** The launch's credential file and origin; none when the Node composes no credentials. */
const launchCredential = (input: OpenInput) =>
  input.dependencies.sessionCredential?.(input.activation.sessionId) ??
  Effect.undefined;

/** Maia's worker MCP server, reading the Session's own credential file (G1). */
const workerMcpOf = (
  input: OpenInput,
  credential: undefined | WorkerMcpCredential,
) =>
  prepareWorkerMcp({
    credential,
    ...(input.dependencies.workerCli === undefined
      ? {}
      : { cli: input.dependencies.workerCli }),
    temporaryDirectory: claudeSessionTemporaryDirectory(input.activation),
    worktree: input.activation.workingDirectory,
  });

/** Maia's worker MCP server for a host Session, when the Node issues credentials. */
const hostWorkerMcp = Effect.fn("ClaudeSession.hostWorkerMcp")(function* (
  input: OpenInput,
) {
  if (input.dependencies.sessionCredential === undefined) return;
  const credential = yield* launchCredential(input);
  yield* sessionTemporaryFolder(input.activation);
  return yield* workerMcpOf(input, credential);
});

/**
 * A host-authority launch: Maia's worker MCP server, reading the Session's
 * own credential file, beside the user's own settings, but no gateway key or
 * worker plugin. Its environment is the host one, which never carries the
 * credential (G1). The request path already passed the shared headroom gate
 * before this launch.
 */
const prepareHostQuery = Effect.fn("ClaudeSession.prepareHostQuery")(function* (
  input: OpenInput,
): Effect.fn.Return<PreparedQuery, NodeRuntimeError, Scope.Scope> {
  const { connection } = yield* requireClaudeConnection(input);
  const approvals = yield* personApprovals(input);
  const workerMcp = yield* hostWorkerMcp(input);
  return {
    ...(approvals === undefined ? {} : { approvals }),
    bridge: new ClaudeProcessBridge(),
    connection,
    environment: hostAuthorityEnvironment(input.dependencies.environment),
    ...withMcp(workerMcp),
    executable: (yield* input.dependencies.resolveExecutable()).executable,
    files: yield* fileSystem,
    readDenials: [],
    sessionUuid: sessionUuidFor(input.activation),
    turns: turnsFor(input),
  };
});

type PreparedQuery = QueryLaunch & {
  readonly connection: Connection;
  /** A `cli-config` account's base URL and key helper, held for this launch. */
  readonly endpoint?: ClaudeWorkerEndpoint;
};

/** The approved executable and file system, with the sandbox mitigation a coding launch carries. */
const executableLaunch = Effect.fn("ClaudeSession.executableLaunch")(function* (
  input: OpenInput,
  gateway: GatewayLaunch | undefined,
) {
  const { executableVersion, hostFiles, platform, resolveExecutable } =
    input.dependencies;
  const { executable, executableSha256 } = yield* resolveExecutable();
  const files = yield* fileSystem;
  const decision: ProcEnvironDecision =
    input.activation.access === "write"
      ? yield* procEnvironMitigation({
          executable,
          files: hostFiles ?? files,
          platform: platform ?? process.platform,
          ...(gateway === undefined ? {} : { gatewayBaseUrl: gateway.baseUrl }),
          ...(executableSha256 === undefined ? {} : { executableSha256 }),
          ...(executableVersion === undefined ? {} : { executableVersion }),
        })
      : { applies: false };
  return {
    executable,
    files,
    ...(decision.applies ? { procEnvironMitigation: true } : {}),
    turns: turnsFor(input, sandboxRaceNote(decision)),
  };
});

/** A sandboxed worker's worktree and start folder, and what each lies outside. */
const workerFoldersOf = ({ activation, dependencies }: OpenInput) => ({
  denials: [
    ...(dependencies.readDenials ?? []),
    sessionTemporaryRoot(activation.runtimeDirectory),
  ],
  folders: [
    activation.workingDirectory,
    ...(activation.startDirectory === undefined
      ? []
      : [activation.startDirectory.path]),
  ],
  stateRoot: activation.nodePrivateRoot,
});

/**
 * A sandboxed worker's activation with its worktree and start folder where
 * the Node checked them: each an existing folder outside every folder
 * private to the Node (the Bash sandbox lets the worktree's grants reopen
 * a denial they contain), spelled as the operating system stores it, so
 * the SDK, the sandbox, the guard and the spawn all name the checked one.
 */
const withCheckedFolders = Effect.fn("ClaudeSession.checkedFolders")(function* (
  input: OpenInput,
) {
  if (input.activation.hostAuthority !== undefined) return input;
  const checked = yield* requireWorkerOutsideDenials(workerFoldersOf(input));
  const [worktree, start] = checked;
  const { startDirectory, workingDirectory } = input.activation;
  return {
    ...input,
    activation: {
      ...input.activation,
      workingDirectory: worktree?.path ?? workingDirectory,
      ...(startDirectory === undefined || start === undefined
        ? {}
        : { startDirectory: { ...startDirectory, path: start.path } }),
    },
    workerFolders: checked,
  };
});

/**
 * Checks a worker's folders again right before the spawn, after the Node
 * made its per-Session folders: they still lie where they did, outside
 * every private folder.
 */
const requireCheckedFolders = (input: OpenInput) =>
  input.workerFolders === undefined
    ? Effect.void
    : requireFoldersUnchanged(workerFoldersOf(input), input.workerFolders);

const prepareWorkerQuery = Effect.fn("ClaudeSession.prepareWorkerQuery")(
  function* (
    input: OpenInput,
  ): Effect.fn.Return<PreparedQuery, NodeRuntimeError, Scope.Scope> {
    const account: ClaudeAccount = yield* requireClaudeConnection(input);
    const approvals = yield* personApprovals(input);
    const launch = {
      ...(approvals === undefined ? {} : { approvals }),
      bridge: new ClaudeProcessBridge(),
      environment: yield* plannedEnvironment(
        input,
        account.connection,
        account.gateway,
      ),
      ...(yield* executableLaunch(input, account.gateway)),
      // The Node's whole private state too, every Session's credential file
      // included: the guard refuses a Read there outright and asks no person
      // (G1), even when the worktree holds the state folder.
      readDenials: yield* deniedLocations([
        ...(input.dependencies.readDenials ?? []),
        input.activation.nodePrivateRoot,
      ]),
      sessionUuid: sessionUuidFor(input.activation),
      temporaryRoots: yield* deniedLocations([
        sessionTemporaryRoot(input.activation.runtimeDirectory),
      ]),
    };
    const workerMcp = yield* workerMcpOf(input, yield* launchCredential(input));
    return { ...launch, ...account, ...withMcp(workerMcp) };
  },
);

const prepareQuery = (input: OpenInput) =>
  input.activation.hostAuthority === undefined
    ? prepareWorkerQuery(input)
    : prepareHostQuery(input);

/**
 * Removes a Session's settings file, then its folder when nothing else lies
 * there (a gateway Session's `config` folder does). The Node alone writes in
 * that 0700 folder, so nothing lands between the check and the removal.
 */
const removeSettingsFile = (files: FileSystem.FileSystem, path: string) =>
  files.remove(path, { force: true }).pipe(
    Effect.andThen(files.readDirectory(dirname(path))),
    Effect.flatMap((left) =>
      left.length === 0
        ? files.remove(dirname(path), { recursive: true })
        : Effect.void,
    ),
    Effect.ignore,
  );

/** Whether `path` is a folder itself, the check `privateFolder` makes: a link to one is not. */
const realFolder = (files: FileSystem.FileSystem, path: string) =>
  files.readLink(path).pipe(
    Effect.as(false),
    Effect.catch(() =>
      files.stat(path).pipe(Effect.map((info) => info.type === "Directory")),
    ),
  );

/** Writes a fresh 0600 file in place of whatever lay at `path`, a link included, and removes it with the scope. */
const writeSettingsFile = (
  files: FileSystem.FileSystem,
  path: string,
  content: string,
) =>
  Effect.acquireRelease(
    privateFolder(files, dirname(path)).pipe(
      Effect.andThen(files.remove(path, { force: true })),
      Effect.andThen(
        files.writeFileString(path, content, { flag: "wx", mode: 0o600 }),
      ),
      Effect.mapError(() =>
        makeNodeRuntimeError(
          "storage_failed",
          "The Claude Session's settings file could not be written.",
        ),
      ),
    ),
    () => removeSettingsFile(files, path),
  );

/**
 * A `cli-config` worker's settings file: written fresh for this launch, 0600
 * in a 0700 folder of the Node's private state, and removed when the
 * Session's scope closes. None for any other launch.
 */
const endpointSettingsFile = Effect.fn("ClaudeSession.endpointSettingsFile")(
  function* (input: OpenInput, launch: PreparedQuery) {
    const { endpoint, environment, files, procEnvironMitigation, readDenials } =
      launch;
    if (endpoint === undefined) return;
    const path = claudeSessionSettingsFile(input.activation);
    const content = claudeEndpointSettings({
      activation: input.activation,
      endpoint,
      environment,
      ...(procEnvironMitigation === undefined ? {} : { procEnvironMitigation }),
      readDenials,
    });
    yield* writeSettingsFile(files, path, content);
    const written: ClaudeSettingsFile = { path, planned: content };
    return written;
  },
);

/** One entry of the Claude state folder: a Session folder loses its settings file; a link or a file stays. */
const sweepEntry = (
  files: FileSystem.FileSystem,
  nodePrivateRoot: string,
  sessionId: string,
) =>
  realFolder(files, join(nodePrivateRoot, "harness", "claude", sessionId)).pipe(
    Effect.flatMap((folder) =>
      folder
        ? removeSettingsFile(
            files,
            claudeSessionSettingsFile({ nodePrivateRoot, sessionId }),
          )
        : Effect.void,
    ),
    Effect.ignore,
  );

/**
 * Removes the `cli-config` workers' settings files a crash (a killed or
 * out-of-memory Node) left in the Node's private state. A Claude worker
 * talks to its Node over that Node's own pipes and ends with it, so when the
 * executor starts, before it admits any Session, no file there belongs to a
 * live worker. It enters Session folders alone, never a link or a file in
 * their place, and removes a folder the file leaves empty. A file it cannot
 * remove stays until the next start.
 */
export const sweepClaudeSettingsFiles = (
  nodePrivateRoot: string,
): Effect.Effect<void> =>
  fileSystem.pipe(
    Effect.flatMap((files) =>
      files
        .readDirectory(join(nodePrivateRoot, "harness", "claude"))
        .pipe(
          Effect.flatMap((sessions) =>
            Effect.forEach(
              sessions,
              (sessionId) => sweepEntry(files, nodePrivateRoot, sessionId),
              { discard: true },
            ),
          ),
        ),
    ),
    Effect.ignore,
  );

/**
 * The repository's own instruction files: a worker's `AGENTS.md` and
 * `CLAUDE.md`, a host-authority Session's `AGENTS.md`, which its own project
 * loading skips. The Node reads them; Claude loads no project settings.
 */
const repositoryInstructionsFor = (
  input: OpenInput,
  files: FileSystem.FileSystem,
) =>
  readRepositoryInstructions(files, {
    names:
      input.activation.hostAuthority === undefined
        ? WORKER_INSTRUCTION_FILES
        : HOST_INSTRUCTION_FILES,
    root: input.activation.workingDirectory,
    start: launchDirectory(input.activation),
  }).pipe(Effect.map(Option.getOrUndefined));

/** Creates the SDK query; the SDK asks the bridge for its process at once. */
const startQuery = Effect.fn("ClaudeSession.startQuery")(function* (
  input: OpenInput,
) {
  const prepared = yield* prepareQuery(input);
  const workerPlugin = yield* workerPluginFor(input, prepared.files);
  const settings = yield* endpointSettingsFile(input, prepared);
  const repositoryInstructions = yield* repositoryInstructionsFor(
    input,
    prepared.files,
  );
  const launch = {
    ...prepared,
    ...(settings === undefined ? {} : { settingsFile: settings.path }),
    ...(repositoryInstructions === undefined ? {} : { repositoryInstructions }),
  };
  const options = optionsFor(input, launch, workerPlugin);
  const query = input.dependencies.query({
    options,
    prompt: launch.turns.prompts,
  });
  return {
    ...launch,
    options,
    query,
    ...withPlugin(workerPlugin),
    ...(settings === undefined ? {} : { endpointSettings: settings }),
  };
});

type StartedQuery = Effect.Success<ReturnType<typeof startQuery>>;

/**
 * Maia's settings file as the SDK finds it at spawn: what Maia planned, and
 * what the file holds now, read by the bounded config-file rule; nothing
 * read back (not a regular file, over 1 MiB or unreadable) fails the check.
 */
const writtenSettings = (
  started: StartedQuery,
): Effect.Effect<ClaudeSettingsFile | undefined> => {
  const settings = started.endpointSettings;
  return settings === undefined
    ? Effect.undefined
    : readCliConfigFile(settings.path).pipe(
        Effect.orElseSucceed(() => Option.none<string>()),
        Effect.map(
          Option.match({
            onNone: () => settings,
            onSome: (written) => ({ ...settings, written }),
          }),
        ),
      );
};

/** The approved executable, the worktree, the access with its read denials and sandbox, and Maia's own plugin, if any. */
const expectedSpawn = (
  input: OpenInput,
  started: StartedQuery,
  settingsFile: ClaudeSettingsFile | undefined,
) => ({
  access: input.activation.access,
  executable: started.executable,
  readDenials: started.readDenials,
  ...(started.options.canUseTool === undefined ? {} : { questions: true }),
  session: {
    id: started.sessionUuid,
    resumed: reopensConversation(input.activation),
  },
  ...(started.options.sandbox === undefined
    ? {}
    : { sandbox: started.options.sandbox }),
  ...(settingsFile === undefined ? {} : { settingsFile }),
  ...(started.workerMcp === undefined ? {} : { workerMcp: started.workerMcp }),
  ...(input.activation.executor.mcpServers === undefined
    ? {}
    : { mcpServers: input.activation.executor.mcpServers }),
  ...(started.workerPlugin === undefined
    ? {}
    : { pluginDirectory: started.workerPlugin.directory }),
  workingDirectory: launchDirectory(input.activation),
});

/** The spawn Claude asked for, once it matches the approved launch and its folder still matches the check. */
const approvedSpawn = Effect.fn("ClaudeSession.approvedSpawn")(function* (
  input: OpenInput,
  started: StartedQuery,
) {
  const spawn =
    input.activation.hostAuthority === undefined
      ? requireExpectedClaudeSpawn(
          started.bridge.spawnRequest,
          expectedSpawn(input, started, yield* writtenSettings(started)),
        )
      : requireExpectedClaudeHostSpawn(started.bridge.spawnRequest, {
          activation: input.activation,
          executable: started.executable,
          ...(started.workerPlugin === undefined
            ? {}
            : { plugin: started.workerPlugin }),
          sessionUuid: started.sessionUuid,
          ...withMcp(started.workerMcp),
        });
  if ("code" in spawn) return yield* Effect.fail(spawn);
  yield* confirmLaunchDirectory(input.activation);
  yield* requireCheckedFolders(input);
  return spawn;
});

/** What the child inherits: Maia's planned variables, or a host Session's allow-list. */
const launchEnvironment = (
  input: OpenInput,
  spawn: SpawnOptions,
  started: StartedQuery,
) =>
  input.activation.hostAuthority === undefined
    ? claudeLaunchEnvironment(
        spawn.env,
        started.options.env as Record<string, string>,
      )
    : hostAuthorityEnvironment(started.options.env as Record<string, string>);

/** Launches the exact approved `claude` through the process manager. */
const launchClaude = Effect.fn("ClaudeSession.launch")(function* (
  input: OpenInput,
  started: StartedQuery,
) {
  const spawn = yield* approvedSpawn(input, started);
  const process_ = yield* input.dependencies.manager.spawn(
    claudeSessionLaunchRequest({
      activation: input.activation,
      environment: launchEnvironment(input, spawn, started),
      readDenials: input.dependencies.readDenials ?? [],
      spawn,
    }),
  );
  if (process_.control !== "process")
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "transport_failed",
        "The Claude process received an invalid control authority.",
      ),
    );
  const diagnostics = yield* connectClaudeProcess(process_, started.bridge);
  return { diagnostics, process_ };
});

/** Claude's answer to initialize, or how its process ended when there is none. */
const initialized = (query: Query, diagnostics: ClaudeProcessDiagnostics) =>
  Effect.tryPromise({
    catch: (error) => error,
    try: () => query.initializationResult(),
  }).pipe(
    Effect.catch((error) =>
      Effect.flatMap(diagnostics.report, (report) =>
        failClaudeInitialization(error, report),
      ),
    ),
  );

/**
 * Claude answers initialize with its account; Maia runs subscription logins.
 * A gateway Session has no subscription: the gateway checks its key. A host
 * Session authenticates as the user configured it, an API key or a proxy
 * endpoint included, so `viaSubscription` is false and a failed or late
 * initialize alone stops it.
 */
const requireSubscription = (
  query: Query,
  viaSubscription: boolean,
  diagnostics: ClaudeProcessDiagnostics,
) =>
  initialized(query, diagnostics).pipe(
    Effect.timeoutOrElse({
      duration: INITIALIZE_TIMEOUT,
      orElse: () =>
        Effect.fail(
          makeNodeRuntimeError(
            "deadline_exceeded",
            "Claude Code did not initialize in time.",
          ),
        ),
    }),
    Effect.flatMap(({ account }) =>
      viaSubscription && account.subscriptionType === undefined
        ? Effect.fail(
            makeNodeRuntimeError(
              "authentication_failed",
              "The Claude Code account is not signed in to a subscription. Run 'maia connection login start <connection>'.",
            ),
          )
        : Effect.void,
    ),
  );

const pump = (query: Query, turns: ClaudeTurns) =>
  Stream.runForEach(
    Stream.fromAsyncIterable(query, () =>
      makeProcessExitError("The Claude process failed."),
    ),
    (message) =>
      Effect.try({
        catch: () => "frame_unreadable" as const,
        try: () => {
          turns.observe(message);
        },
      }).pipe(
        Effect.catch(() =>
          Effect.logWarning("maia.node.claude_session_frame_dropped"),
        ),
      ),
  ).pipe(
    Effect.matchEffect({
      onFailure: (error) =>
        Effect.sync(() => {
          turns.end(error);
        }),
      onSuccess: () =>
        Effect.sync(() => {
          turns.end(makeProcessExitError("Claude Code exited."));
        }),
    }),
  );

/**
 * The model and effort the running Claude holds, as the launch set them and
 * each turn since changed them.
 */
type AppliedSettings = { effort?: null | string; model?: string };

type PromptContext = {
  readonly applied: AppliedSettings;
  readonly input: OpenInput;
  readonly started: Started;
};

const launchSettings = ({ executor }: OpenInput["activation"]) => {
  const effort = claudeEffort(executor.effort);
  return {
    ...(effort === undefined ? {} : { effort }),
    ...(executor.model === undefined ? {} : { model: executor.model }),
  };
};

const settingRefused = (setting: string, value: string) => (error: unknown) =>
  makeNodeRuntimeError(
    "configuration_invalid",
    `Claude Code did not take ${setting} ${value}: ${error instanceof Error ? error.message : String(error)}`,
  );

/**
 * Brings the running Claude to the model and effort the Session holds now
 * (`session.settings.set`) before a turn's prompt. Claude Code takes both
 * mid-Session in streaming input mode and keeps them for the turns after, so
 * Maia sends a value when it differs from the last one Claude took. A level Claude Code does not
 * define is never mapped to another one.
 */
const applySettings = Effect.fn("ClaudeSession.applySettings")(function* (
  { applied, started }: PromptContext,
  settings: ConversationTurnSettings | undefined,
) {
  const model = settings?.model;
  if (model !== undefined && model !== applied.model) {
    yield* Effect.tryPromise({
      catch: settingRefused("model", model),
      try: () => started.query.setModel(model),
    });
    applied.model = model;
  }
  if (settings === undefined) return;
  const effort = claudeEffort(settings.effort);
  const inherits =
    applied.effort === undefined && settings.useDefaultEffort !== true;
  if (effort === undefined && (settings.effort !== undefined || inherits))
    return;
  const level = effort ?? defaultEffort;
  if (level !== applied.effort) {
    yield* Effect.tryPromise({
      catch: settingRefused("effort", effort ?? "default"),
      try: () => started.query.applyFlagSettings({ effortLevel: level }),
    });
    applied.effort = level;
  }
});

/**
 * A gateway Session has no plan, nor has an account whose CLI settings name
 * its own endpoint, and a host Session may not run on the Connection's.
 */
const runsOnPlan = (input: OpenInput, started: Started): boolean =>
  started.gateway === undefined &&
  started.connection.endpoint === undefined &&
  input.activation.hostAuthority === undefined;

const USAGE_READ_DEADLINE = "20 seconds";

/**
 * Asks the running Claude for its plan usage (the CLI's own `/usage`) and
 * stores it for the account. Best effort: a failed read changes nothing.
 */
const recordPlanUsage = (input: OpenInput, started: Started) => {
  const record = input.dependencies.recordUsage;
  if (record === undefined || !runsOnPlan(input, started)) return Effect.void;
  const { query } = started;
  return Effect.tryPromise({
    catch: () =>
      makeNodeRuntimeError("transport_failed", "Claude did not report usage."),
    try: () =>
      query.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({
        skipBehaviors: true,
      }),
  }).pipe(
    Effect.flatMap((response) =>
      DateTime.now.pipe(
        Effect.map((now) =>
          claudeUsageFromResponse(response, DateTime.formatIso(now)),
        ),
      ),
    ),
    Effect.flatMap((usage) =>
      record(input.activation.executor.connectionId, usage),
    ),
    Effect.timeout(USAGE_READ_DEADLINE),
    Effect.ignore,
  );
};

/**
 * Marks the account limited when Claude rejected its subscription window; a
 * gateway keeps its own quotas, so its Connection records none.
 */
const recordRejectedWindow = (context: PromptContext) =>
  Effect.suspend(() => {
    const { limitedUntil } = context.started.turns;
    return limitedUntil === undefined || context.started.gateway !== undefined
      ? Effect.void
      : context.input.dependencies.recordLimit({
          connectionId: context.input.activation.executor.connectionId,
          limitedUntil,
        });
  }).pipe(Effect.catch(() => Effect.void));

const interruptTurn = (context: PromptContext, requestId: string) =>
  Effect.suspend(() =>
    context.started.turns.markInterrupted(requestId)
      ? Effect.tryPromise({
          catch: () =>
            makeNodeRuntimeError(
              "outcome_unknown",
              "Claude did not acknowledge the interrupt.",
            ),
          try: () => context.started.query.interrupt(),
        }).pipe(
          Effect.asVoid,
          Effect.tapError(() =>
            Effect.sync(() => {
              context.started.turns.interruptFailed(requestId);
            }),
          ),
        )
      : Effect.void,
  );

type PromptRequest = {
  readonly adopt?: string;
  readonly attachments?: readonly ConversationAttachment[];
  readonly message: string;
  readonly requestId: string;
  readonly resumed?: "node_restart";
  readonly settings?: ConversationTurnSettings;
  readonly turnId: string;
};

const startClaudeTurn = (
  started: Started,
  {
    adopt,
    attachments,
    message: text,
    requestId,
    resumed,
    turnId,
  }: PromptRequest,
) =>
  started.turns.start({
    ...(adopt === undefined ? {} : { adopt }),
    ...(attachments === undefined ? {} : { attachments }),
    requestId,
    ...(resumed === undefined ? {} : { resumed }),
    text,
    turnId,
  });

/** Hands a message to the running turn; a turn that is not running refuses it. */
const steerTurn = (
  context: PromptContext,
  requestId: string,
  message: string,
): Effect.Effect<void, NodeRuntimeError> =>
  Effect.suspend(() =>
    context.started.turns.steer(requestId, message)
      ? Effect.void
      : Effect.fail(
          makeNodeRuntimeError(
            "storage_conflict",
            "The Claude turn is not running.",
            false,
          ),
        ),
  );

/**
 * A sent turn's key in the transcript, its person message's UUID. An adopted
 * loop sent none, and a turn that continues after a Node stop keeps the key
 * its first message gave it.
 */
const nativeTurn = ({ adopt, resumed, turnId }: PromptRequest) =>
  adopt === undefined && resumed === undefined
    ? { nativeTurnId: claudeTurnMessageId(turnId) }
    : {};

/**
 * Runs one turn. A loop Claude started itself runs to its end before another
 * prompt: its own wake turn adopts it, and Claude takes this prompt after
 * it.
 */
const prompt = Effect.fn("ClaudeSession.prompt")(function* (
  context: PromptContext,
  request: PromptRequest,
): Effect.fn.Return<ConversationPromptRun, NodeRuntimeError> {
  const { adopt, requestId, settings } = request;
  const unadopted = context.started.turns.unadoptedLoop();
  if (adopt === undefined && unadopted !== undefined)
    yield* Deferred.await(unadopted).pipe(Effect.ignore);
  if (adopt === undefined) yield* applySettings(context, settings);
  const deferred = startClaudeTurn(context.started, request);
  if (deferred === undefined)
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "frame_invalid",
        "A Claude turn is already running.",
      ),
    );
  return {
    interrupt: interruptTurn(context, requestId),
    ...nativeTurn(request),
    requestId,
    settled: Deferred.await(deferred).pipe(
      Effect.tapError(() => recordRejectedWindow(context)),
      Effect.ensuring(
        Effect.forkDetach(recordPlanUsage(context.input, context.started)),
      ),
    ),
    steer: (message) => steerTurn(context, requestId, message),
  };
});

/**
 * Stops one background task through Claude's own per-task stop, which ends
 * that task's process tree alone; its end arrives as a task notification.
 */
const stopTask = (started: Started, taskId: string) =>
  Effect.tryPromise({
    catch: () =>
      makeNodeRuntimeError(
        "outcome_unknown",
        "Claude did not acknowledge the stop of the background job.",
      ),
    try: () => started.query.stopTask(taskId),
  });

const closeQuery = (started: Started) =>
  Effect.sync(() => {
    started.turns.prompts.close();
    started.query.close();
  });

/**
 * Starts Claude, checks its login and begins reading its messages. Scope
 * finalizers run last-first: closing the query after the pump starts ends
 * its pending read, so the pump's iterator can return while Claude idles.
 */
const runClaude = Effect.fn("ClaudeSession.run")(function* (input: OpenInput) {
  const started = yield* startQuery(input);
  yield* Effect.addFinalizer(() => closeQuery(started));
  const { diagnostics, process_ } = yield* launchClaude(input, started);
  yield* requireSubscription(
    started.query,
    runsOnPlan(input, started),
    diagnostics,
  );
  yield* Effect.forkScoped(pump(started.query, started.turns));
  yield* Effect.forkScoped(recordPlanUsage(input, started));
  yield* Effect.addFinalizer(() => closeQuery(started));
  return { process_, started };
});

/**
 * The approved binary's version, which the Session reports as its harness
 * version and its declared commands follow; none without a version reader
 * or the binary's digest, or when the read finds none.
 */
const harnessVersion = Effect.fn("ClaudeSession.harnessVersion")(function* ({
  executableVersion,
  resolveExecutable,
}: ClaudeExecutorDependencies) {
  if (executableVersion === undefined) return {};
  const { executable, executableSha256 } = yield* resolveExecutable();
  if (executableSha256 === undefined) return {};
  const version = yield* executableVersion({
    path: executable,
    sha256: executableSha256,
  });
  return Option.isSome(version) ? { executableVersion: version.value } : {};
});

/** Opens one Claude Code session for a durable Maia Session. */
export const openClaudeConversation = Effect.fn("ClaudeSession.open")(
  function* (
    opened: OpenInput,
  ): Effect.fn.Return<SessionConversation, NodeRuntimeError, Scope.Scope> {
    const input = yield* withCheckedFolders(opened);
    const { process_, started } = yield* runClaude(input);
    const applied: AppliedSettings = launchSettings(input.activation);
    return {
      binding: {
        runtimeSessionId: started.sessionUuid,
        runtimeThreadId: started.sessionUuid,
      },
      ...(yield* harnessVersion(input.dependencies)),
      failure: Deferred.await(started.turns.failure),
      observe: process_.latestSnapshot.pipe(
        Effect.map((snapshot) => ({
          activity: started.turns.activity.snapshot(),
          process: conversationProcessUsage(snapshot),
        })),
      ),
      prompt: (request) => prompt({ applied, input, started }, request),
      stopBackgroundJob: (taskId) => stopTask(started, taskId),
    };
  },
);
