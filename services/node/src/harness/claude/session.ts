import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { mkdir } from "node:fs/promises";

import type {
  Options,
  Query,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import type { Connection, ConnectionUsage } from "@maiaos/protocol";
import { DateTime, Deferred, Effect, type Scope, Stream } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors.js";
import type { ProcessResourceManagerService } from "../../runtime/process/resource/contract/contract.js";
import type {
  ConversationPromptRun,
  ExecutorSessionActivationInput,
  SessionConversation,
} from "../conversation/index.js";
import { conversationProcessUsage } from "../conversation/observation.js";

import { ClaudeProcessBridge } from "./process-bridge.js";
import { connectClaudeProcess } from "./process-connection.js";
import {
  claudeLaunchEnvironment,
  claudeSessionEnvironment,
  claudeSessionLaunchRequest,
  claudeSessionOptions,
  claudeSessionTemporaryDirectory,
  requireExpectedClaudeSpawn,
} from "./session-launch.js";
import { ClaudeTurns } from "./turns.js";
import { claudeUsageFromResponse } from "./usage.js";

/** The Agent SDK's `query`, injectable so tests drive a scripted Claude. */
export type ClaudeQueryFunction = (input: {
  readonly options: Options;
  readonly prompt: AsyncIterable<SDKUserMessage>;
}) => Query;

export type ClaudeExecutorDependencies = {
  readonly environment: Readonly<NodeJS.ProcessEnv>;
  /** Ports the Session leases at launch; it never fails a launch. */
  readonly leasedPorts?: (
    sessionId: string,
  ) => Effect.Effect<readonly number[]>;
  readonly maiaVersion: string;
  readonly manager: ProcessResourceManagerService;
  readonly query: ClaudeQueryFunction;
  readonly readConnection: (
    connectionId: string,
  ) => Effect.Effect<Connection, NodeRuntimeError>;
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
};

type OpenInput = {
  readonly activation: ExecutorSessionActivationInput;
  readonly dependencies: ClaudeExecutorDependencies;
};

const INITIALIZE_TIMEOUT = "60 seconds";

const realpath = (path: string): string | undefined => {
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
};

const privateDirectory = (path: string) =>
  Effect.tryPromise({
    catch: () =>
      makeNodeRuntimeError(
        "storage_failed",
        "The Claude Session directory could not be prepared.",
      ),
    try: () => mkdir(path, { mode: 0o700, recursive: true }),
  });

const requireClaudeConnection = Effect.fn("ClaudeSession.requireConnection")(
  function* (input: OpenInput) {
    const connection = yield* input.dependencies.readConnection(
      input.activation.executor.connectionId,
    );
    if (connection.executor !== "claude-code" || connection.state !== "enabled")
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "configuration_invalid",
          "The Session's Claude Code connection is not enabled.",
        ),
      );
    yield* privateDirectory(claudeSessionTemporaryDirectory(input.activation));
    if (connection.configRoot.kind === "maia-managed")
      yield* privateDirectory(connection.configRoot.path);
    return connection;
  },
);

const sessionUuidFor = (activation: ExecutorSessionActivationInput): string =>
  activation.request.kind === "resume"
    ? activation.request.runtimeThreadId
    : randomUUID();

type Started = {
  readonly bridge: ClaudeProcessBridge;
  readonly connection: Connection;
  readonly query: Query;
  readonly sessionUuid: string;
  readonly turns: ClaudeTurns;
};

/** Maia's planned variables, with `MAIA_PORTS` when the Session already leases ports. */
const plannedEnvironment = Effect.fn("ClaudeSession.plannedEnvironment")(
  function* (input: OpenInput, connection: Connection) {
    const leasedPorts = yield* input.dependencies.leasedPorts?.(
      input.activation.sessionId,
    ) ?? Effect.succeed([]);
    return claudeSessionEnvironment({
      activation: input.activation,
      base: input.dependencies.environment,
      clientApp: `maia/${input.dependencies.maiaVersion}`,
      connection,
      leasedPorts,
    });
  },
);

/** Creates the SDK query; the SDK asks the bridge for its process at once. */
const startQuery = Effect.fn("ClaudeSession.startQuery")(function* (
  input: OpenInput,
) {
  const connection = yield* requireClaudeConnection(input);
  const { executable } = yield* input.dependencies.resolveExecutable();
  const environment = yield* plannedEnvironment(input, connection);
  const bridge = new ClaudeProcessBridge();
  const turns = new ClaudeTurns();
  const sessionUuid = sessionUuidFor(input.activation);
  const worktree = realpath(input.activation.workingDirectory);
  const options = claudeSessionOptions({
    activation: input.activation,
    environment,
    executable,
    guard: turns.guard({
      realpath,
      worktree: worktree ?? input.activation.workingDirectory,
    }),
    sessionUuid,
    spawn: (request) => bridge.capture(request),
  });
  const query = input.dependencies.query({ options, prompt: turns.prompts });
  return { bridge, connection, executable, options, query, sessionUuid, turns };
});

/** Launches the exact approved `claude` through the process manager. */
const launchClaude = Effect.fn("ClaudeSession.launch")(function* (
  input: OpenInput,
  started: Effect.Success<ReturnType<typeof startQuery>>,
) {
  const spawn = requireExpectedClaudeSpawn(started.bridge.spawnRequest, {
    executable: started.executable,
    workingDirectory: input.activation.workingDirectory,
  });
  if ("code" in spawn) return yield* Effect.fail(spawn);
  const process_ = yield* input.dependencies.manager.spawn(
    claudeSessionLaunchRequest({
      activation: input.activation,
      environment: claudeLaunchEnvironment(
        spawn.env,
        started.options.env as Record<string, string>,
      ),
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
  yield* connectClaudeProcess(process_, started.bridge);
  return process_;
});

/** Claude answers initialize with its account; Maia runs subscription logins. */
const requireSubscription = (query: Query) =>
  Effect.tryPromise({
    catch: () =>
      makeNodeRuntimeError(
        "transport_failed",
        "Claude Code did not finish its initialization.",
      ),
    try: () => query.initializationResult(),
  }).pipe(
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
      account.subscriptionType === undefined
        ? Effect.fail(
            makeNodeRuntimeError(
              "authentication_failed",
              "The Claude Code account is not signed in to a subscription. Run 'maia connection login'.",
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
      Effect.sync(() => {
        turns.observe(message);
      }),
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
 * stores it for the account. Best effort: a failed read changes nothing.
 */
const recordPlanUsage = (input: OpenInput, query: Query) => {
  const record = input.dependencies.recordUsage;
  if (record === undefined) return Effect.void;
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

/** Marks the account limited when Claude rejected its subscription window. */
const recordRejectedWindow = (context: PromptContext) =>
  Effect.suspend(() => {
    const { limitedUntil } = context.started.turns;
    return limitedUntil === undefined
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
        }).pipe(Effect.asVoid)
      : Effect.void,
  );

const prompt = Effect.fn("ClaudeSession.prompt")(function* (
  context: PromptContext,
  request: { readonly message: string; readonly requestId: string },
): Effect.fn.Return<ConversationPromptRun, NodeRuntimeError> {
  const deferred = context.started.turns.start(
    request.requestId,
    request.message,
  );
  if (deferred === undefined)
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "frame_invalid",
        "A Claude turn is already running.",
      ),
    );
  return {
    interrupt: interruptTurn(context, request.requestId),
    requestId: request.requestId,
    settled: Deferred.await(deferred).pipe(
      Effect.tapError(() => recordRejectedWindow(context)),
      Effect.ensuring(
        Effect.forkDetach(
          recordPlanUsage(context.input, context.started.query),
        ),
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
  const process_ = yield* launchClaude(input, started);
  yield* requireSubscription(started.query);
  yield* Effect.forkScoped(pump(started.query, started.turns));
  yield* Effect.forkScoped(recordPlanUsage(input, started.query));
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
