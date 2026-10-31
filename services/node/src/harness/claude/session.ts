import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { mkdir } from "node:fs/promises";

import type {
  Options,
  Query,
  SDKUserMessage,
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
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import type { ProcessResourceManagerService } from "../../runtime/process/resource/contract/index.js";
import { confirmLaunchDirectory } from "../../runtime/start-directory/index.js";
import type { SecretStoreService } from "../../secret-store/index.js";
import type { SessionItemSink } from "../../session/stream/index.js";
import {
  type ActivationPreparation,
  conversationProcessUsage,
  type ConversationPromptRun,
  type ExecutorEffort,
  type ExecutorSessionActivationInput,
  injectsWorkerTools,
  type SessionConversation,
  type WorkerApprovalOutcome,
  type WorkerApprovals,
} from "../conversation/index.js";
import { type GatewayLaunch, resolveGatewayLaunch } from "../gateway/index.js";
import type { ExecutorHost } from "../sandbox-host/index.js";
import {
  prepareWorkerMcp,
  WORKER_MCP_SERVER,
  WORKER_MCP_TOOLS,
  type WorkerMcpLaunch,
} from "../worker-mcp/index.js";

import { ClaudeItemStream } from "./items.js";
import { realLocation } from "./policy.js";
import { ClaudeProcessBridge } from "./process-bridge.js";
import {
  type ClaudeProcessDiagnostics,
  connectClaudeProcess,
  failClaudeInitialization,
} from "./process-connection.js";
import {
  claudeEffort,
  claudeLaunchEnvironment,
  claudeSessionConfigDirectory,
  claudeSessionEnvironment,
  claudeSessionLaunchRequest,
  claudeSessionOptions,
  claudeSessionTemporaryDirectory,
  type ClaudeWorkerPlugin,
  claudeWorkerPlugin,
  launchDirectory,
  requireExpectedClaudeSpawn,
  requireSandboxSocketRoom,
} from "./session-launch.js";
import { type ClaudeApprovals, ClaudeTurns } from "./turns.js";
import { claudeUsageFromResponse } from "./usage.js";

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
   * What a Linux host gives the vendor's own sandbox; Session creation
   * refuses up front when it lacks a prerequisite. Absent elsewhere.
   */
  readonly executorHost?: Effect.Effect<ExecutorHost | undefined>;
  /** Ports the Session leases at launch; it never fails a launch. */
  readonly leasedPorts?: (
    sessionId: string,
  ) => Effect.Effect<readonly number[]>;
  readonly maiaVersion: string;
  readonly manager: ProcessResourceManagerService;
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
    { readonly executable: string },
    NodeRuntimeError
  >;
  /** Where a launch finds a gateway Connection's key; a gateway Session fails closed without it. */
  readonly secrets?: SecretStoreService;
  /**
   * The Session-bound credential a launch mints, as launch variables; a
   * failure fails the launch, so no worker starts without its own.
   */
  readonly sessionCredential?: (
    sessionId: string,
  ) => Effect.Effect<
    Readonly<Record<string, string>>,
    NodeRuntimeError,
    Scope.Scope
  >;
};

type OpenInput = {
  readonly activation: ExecutorSessionActivationInput;
  readonly dependencies: ClaudeExecutorDependencies;
  /** Where the conversation reports its items, when the Node streams them. */
  readonly items?: SessionItemSink;
  /** What this launch's preparation injected, such as worker Skills. */
  readonly preparation?: ActivationPreparation;
};

const INITIALIZE_TIMEOUT = "60 seconds";

const realpath = (path: string): string | undefined => {
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
};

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
 * The Session's Claude Code account, or its gateway with the key read for
 * this launch. A disabled Connection, of either kind, fails closed.
 */
const requireClaudeConnection = Effect.fn("ClaudeSession.requireConnection")(
  function* (input: OpenInput) {
    const connection = yield* input.dependencies.readConnection(
      input.activation.executor.connectionId,
    );
    if (
      (connection.executor !== "claude-code" &&
        connection.executor !== "gateway") ||
      connection.state !== "enabled"
    )
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "configuration_invalid",
          "The Session's Claude Code connection is not enabled.",
        ),
      );
    yield* requireLaunchable(input);
    const gateway = yield* resolveGatewayLaunch(
      input.dependencies.secrets,
      connection,
      input.activation.executor.model,
    );
    yield* privateDirectory(claudeSessionTemporaryDirectory(input.activation));
    if (gateway !== undefined)
      yield* privateDirectory(claudeSessionConfigDirectory(input.activation));
    else if (connection.configRoot.kind === "maia-managed")
      yield* privateDirectory(connection.configRoot.path);
    return { connection, gateway };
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
    const sessionCredential = yield* input.dependencies.sessionCredential?.(
      input.activation.sessionId,
    ) ?? Effect.succeed({});
    return claudeSessionEnvironment({
      activation: input.activation,
      base: input.dependencies.environment,
      clientApp: `maia/${input.dependencies.maiaVersion}`,
      connection,
      ...(gateway === undefined ? {} : { gateway }),
      leasedPorts,
      sessionCredential,
    });
  },
);

type QueryLaunch = {
  readonly approvals?: ClaudeApprovals;
  readonly bridge: ClaudeProcessBridge;
  readonly environment: Record<string, string>;
  readonly executable: string;
  readonly files: FileSystem.FileSystem;
  /** The read denials as named and where they lie. */
  readonly readDenials: readonly string[];
  readonly sessionUuid: string;
  readonly turns: ClaudeTurns;
  readonly workerMcp?: WorkerMcpLaunch;
};

/**
 * The read denials as named and where they lie, through the nearest folder
 * that exists for one not created yet, so a link in either path cannot
 * route a read around them.
 */
const deniedLocations = (paths: readonly string[]): readonly string[] => [
  ...new Set(paths.flatMap((path) => [path, realLocation(realpath, path)])),
];

const withPlugin = (workerPlugin: ClaudeWorkerPlugin | undefined) =>
  workerPlugin === undefined ? {} : { workerPlugin };

/**
 * Maia's worker profile around the planned environment and the bridge's
 * spawner, with the Skills Maia injected for the guard and the Skill tool.
 */
const queryOptions = (
  { activation }: OpenInput,
  { approvals, bridge, files, turns, ...launch }: QueryLaunch,
  workerPlugin: ClaudeWorkerPlugin | undefined,
) =>
  claudeSessionOptions({
    ...launch,
    activation,
    guard: turns.guard({
      access: activation.access,
      ...(approvals === undefined ? {} : { approvals }),
      mcpTools:
        launch.workerMcp === undefined
          ? []
          : WORKER_MCP_TOOLS.map(
              (name) => `mcp__${WORKER_MCP_SERVER}__${name}`,
            ),
      readDenials: launch.readDenials,
      realpath,
      skills: workerPlugin?.skills ?? [],
      unsafeLink: unsafeLinkIn(files),
      worktree:
        realpath(activation.workingDirectory) ?? activation.workingDirectory,
    }),
    questions: approvals !== undefined,
    spawn: (request) => bridge.capture(request),
    ...withPlugin(workerPlugin),
  });

/**
 * A coding worker's hold for a person, in the Session's scope: a stop, or
 * Claude abandoning the call, interrupts the wait, which denies.
 */
const personApprovals = Effect.fn("ClaudeSession.personApprovals")(function* (
  input: OpenInput,
) {
  const approvals = input.dependencies.approvals;
  if (approvals === undefined || input.activation.access !== "write") return;
  const run = yield* FiberSet.makeRuntimePromise<
    never,
    WorkerApprovalOutcome,
    never
  >();
  return {
    ask: (request, signal) =>
      run(approvals.ask(request, input.items), { signal }),
    sessionId: input.activation.sessionId,
    workspaceId: input.activation.workspaceId,
  } satisfies ClaudeApprovals;
});

const workerPluginFor = (input: OpenInput, files: FileSystem.FileSystem) =>
  claudeWorkerPlugin(
    files,
    input.activation.nodePrivateRoot,
    input.preparation,
  );

const turnsFor = (input: OpenInput) =>
  new ClaudeTurns(
    input.items === undefined ? undefined : new ClaudeItemStream(input.items),
  );

const withMcp = (workerMcp: undefined | WorkerMcpLaunch) =>
  workerMcp === undefined ? {} : { workerMcp };

const prepareQuery = Effect.fn("ClaudeSession.prepareQuery")(function* (
  input: OpenInput,
) {
  const { connection, gateway } = yield* requireClaudeConnection(input);
  const approvals = yield* personApprovals(input);
  const launch = {
    ...(approvals === undefined ? {} : { approvals }),
    bridge: new ClaudeProcessBridge(),
    environment: yield* plannedEnvironment(input, connection, gateway),
    executable: (yield* input.dependencies.resolveExecutable()).executable,
    files: yield* fileSystem,
    readDenials: deniedLocations(input.dependencies.readDenials ?? []),
    sessionUuid: sessionUuidFor(input.activation),
    turns: turnsFor(input),
  };
  const workerMcp = injectsWorkerTools(input.activation)
    ? yield* prepareWorkerMcp({
        credential: launch.environment,
        environment: input.dependencies.environment,
        temporaryDirectory: claudeSessionTemporaryDirectory(input.activation),
        worktree: input.activation.workingDirectory,
      })
    : undefined;
  return {
    ...launch,
    connection,
    ...withMcp(workerMcp),
    ...(gateway === undefined ? {} : { gateway }),
  };
});

/** Creates the SDK query; the SDK asks the bridge for its process at once. */
const startQuery = Effect.fn("ClaudeSession.startQuery")(function* (
  input: OpenInput,
) {
  const launch = yield* prepareQuery(input);
  const workerPlugin = yield* workerPluginFor(input, launch.files);
  const options = queryOptions(input, launch, workerPlugin);
  const query = input.dependencies.query({
    options,
    prompt: launch.turns.prompts,
  });
  return { ...launch, options, query, ...withPlugin(workerPlugin) };
});

type StartedQuery = Effect.Success<ReturnType<typeof startQuery>>;

/** The approved executable, the worktree, the access with its read denials and sandbox, and Maia's own plugin, if any. */
const expectedSpawn = (input: OpenInput, started: StartedQuery) => ({
  access: input.activation.access,
  executable: started.executable,
  readDenials: started.readDenials,
  ...(started.options.sandbox === undefined
    ? {}
    : { sandbox: started.options.sandbox }),
  ...(started.workerMcp === undefined ? {} : { workerMcp: started.workerMcp }),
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
  const spawn = requireExpectedClaudeSpawn(
    started.bridge.spawnRequest,
    expectedSpawn(input, started),
  );
  if ("code" in spawn) return yield* Effect.fail(spawn);
  yield* confirmLaunchDirectory(input.activation);
  return spawn;
});

/** Launches the exact approved `claude` through the process manager. */
const launchClaude = Effect.fn("ClaudeSession.launch")(function* (
  input: OpenInput,
  started: StartedQuery,
) {
  const spawn = yield* approvedSpawn(input, started);
  const process_ = yield* input.dependencies.manager.spawn(
    claudeSessionLaunchRequest({
      activation: input.activation,
      environment: claudeLaunchEnvironment(
        spawn.env,
        started.options.env as Record<string, string>,
      ),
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
 * A gateway Session has no subscription: the gateway checks its key.
 */
const requireSubscription = (
  query: Query,
  gateway: boolean,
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
      !gateway && account.subscriptionType === undefined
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
      makeNodeRuntimeError("transport_failed", "The Claude process failed."),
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
          turns.end(
            makeNodeRuntimeError("transport_failed", "Claude Code exited."),
          );
        }),
    }),
  );

type PromptContext = { readonly input: OpenInput; readonly started: Started };

const USAGE_READ_DEADLINE = "20 seconds";

/**
 * Asks the running Claude for its plan usage (the CLI's own `/usage`) and
 * stores it for the account. Best effort: a failed read changes nothing. A
 * gateway Session has no plan.
 */
const recordPlanUsage = (input: OpenInput, started: Started) => {
  const record = input.dependencies.recordUsage;
  if (record === undefined || started.gateway !== undefined) return Effect.void;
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

const prompt = Effect.fn("ClaudeSession.prompt")(function* (
  context: PromptContext,
  request: {
    readonly message: string;
    readonly requestId: string;
    readonly turnId: string;
  },
): Effect.fn.Return<ConversationPromptRun, NodeRuntimeError> {
  const { message: text, requestId, turnId } = request;
  const deferred = context.started.turns.start({ requestId, text, turnId });
  if (deferred === undefined)
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "frame_invalid",
        "A Claude turn is already running.",
      ),
    );
  return {
    interrupt: interruptTurn(context, requestId),
    requestId,
    settled: Deferred.await(deferred).pipe(
      Effect.tapError(() => recordRejectedWindow(context)),
      Effect.ensuring(
        Effect.forkDetach(recordPlanUsage(context.input, context.started)),
      ),
    ),
  };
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
    started.gateway !== undefined,
    diagnostics,
  );
  yield* Effect.forkScoped(pump(started.query, started.turns));
  yield* Effect.forkScoped(recordPlanUsage(input, started));
  yield* Effect.addFinalizer(() => closeQuery(started));
  return { process_, started };
});

/** Opens one Claude Code session for a durable Maia Session. */
export const openClaudeConversation = Effect.fn("ClaudeSession.open")(
  function* (
    input: OpenInput,
  ): Effect.fn.Return<SessionConversation, NodeRuntimeError, Scope.Scope> {
    const { process_, started } = yield* runClaude(input);
    return {
      binding: {
        runtimeSessionId: started.sessionUuid,
        runtimeThreadId: started.sessionUuid,
      },
      failure: Deferred.await(started.turns.failure),
      observe: process_.latestSnapshot.pipe(
        Effect.map((snapshot) => ({
          activity: started.turns.activity.snapshot(),
          process: conversationProcessUsage(snapshot),
        })),
      ),
      prompt: (request) => prompt({ input, started }, request),
    };
  },
);
