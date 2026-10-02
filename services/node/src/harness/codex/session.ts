import { mkdir } from "node:fs/promises";

import type { Connection } from "@maiaos/protocol";
import { Deferred, Effect, type Scope } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import type { ProcessResourceManagerService } from "../../runtime/process/resource/contract/index.js";
import type { SessionItemSink } from "../../session/stream/index.js";
import {
  conversationProcessUsage,
  type ConversationPromptRun,
  type ConversationSettlement,
  type ExecutorSessionActivationInput,
  type SessionConversation,
} from "../conversation/index.js";
import { resolveGatewayLaunch } from "../gateway/index.js";

import { CodexItemStream } from "./items.js";
import {
  type CodexRpcRecord,
  CodexSessionChannel,
  codexTurnBudget,
} from "./session-channel.js";
import {
  codexSessionHomeDirectory,
  codexSessionLaunch,
  codexSessionTemporaryDirectory,
} from "./session-launch.js";
import { listCodexMcpServerNames } from "./session-mcp.js";
import {
  codexLimitResetAt,
  codexThreadId,
  completedCodexItem,
  completedCodexTurn,
  isCodexUsageLimit,
  requireCodexAccount,
  requireSupportedCodexVersion,
  startedCodexTurn,
} from "./session-protocol.js";
import { acquireCodexSessionProcess } from "./transport/index.js";

export type CodexExecutorDependencies = {
  readonly environment: Readonly<NodeJS.ProcessEnv>;
  /** Ports the Session leases at launch; it never fails a launch. */
  readonly leasedPorts?: (
    sessionId: string,
  ) => Effect.Effect<readonly number[]>;
  readonly maiaVersion: string;
  readonly manager: ProcessResourceManagerService;
  readonly readConnection: (
    connectionId: string,
  ) => Effect.Effect<Connection, NodeRuntimeError>;
  /** Paths every Session tree must not read: the runtime directory and auth file. */
  readonly readDenials?: readonly string[];
  readonly recordLimit: (input: {
    readonly connectionId: string;
    readonly limitedUntil: string;
  }) => Effect.Effect<void, NodeRuntimeError>;
  readonly resolveExecutable: () => Effect.Effect<
    {
      readonly executable: string;
      readonly prefixArguments: readonly string[];
    },
    NodeRuntimeError
  >;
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
  readonly dependencies: CodexExecutorDependencies;
  readonly items?: SessionItemSink;
};

const privateDirectory = (path: string) =>
  Effect.tryPromise({
    catch: () =>
      makeNodeRuntimeError(
        "storage_failed",
        "The Codex Session directory could not be prepared.",
      ),
    try: () => mkdir(path, { mode: 0o700, recursive: true }),
  });

/**
 * The Session's Codex account, or its gateway with the key read for this
 * launch. A disabled Connection, of either kind, fails closed.
 */
const requireCodexConnection = Effect.fn("CodexSession.requireConnection")(
  function* (input: OpenInput) {
    const connection = yield* input.dependencies.readConnection(
      input.activation.executor.connectionId,
    );
    if (
      (connection.executor !== "codex-cli" &&
        connection.executor !== "gateway") ||
      connection.state !== "enabled"
    )
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "configuration_invalid",
          "The Session's Codex connection is not enabled.",
        ),
      );
    const gateway = yield* resolveGatewayLaunch(
      connection,
      input.activation.executor.model,
    );
    yield* privateDirectory(codexSessionTemporaryDirectory(input.activation));
    if (gateway !== undefined)
      yield* privateDirectory(codexSessionHomeDirectory(input.activation));
    else if (connection.configRoot.kind === "maia-managed")
      yield* privateDirectory(connection.configRoot.path);
    return { connection, gateway };
  },
);

const handshake = Effect.fn("CodexSession.handshake")(function* (
  channel: CodexSessionChannel,
  maiaVersion: string,
) {
  const initialized = yield* channel.request({
    method: "initialize",
    params: {
      clientInfo: {
        name: "maia_node",
        title: "Maia Node",
        version: maiaVersion,
      },
    },
  });
  const version = yield* requireSupportedCodexVersion(initialized);
  channel.notify("initialized", {});
  yield* requireCodexAccount(
    yield* channel.request({
      method: "account/read",
      params: { refreshToken: false },
    }),
  );
  return version;
});

const openThread = (
  channel: CodexSessionChannel,
  activation: ExecutorSessionActivationInput,
) =>
  channel
    .request(
      activation.request.kind === "start"
        ? {
            method: "thread/start",
            params: {
              approvalPolicy: "never",
              cwd: activation.workingDirectory,
            },
          }
        : {
            method: "thread/resume",
            params: {
              approvalPolicy: "never",
              cwd: activation.workingDirectory,
              threadId: activation.request.runtimeThreadId,
            },
          },
    )
    .pipe(Effect.flatMap(codexThreadId));

type TurnState = {
  lastText: string;
  limited: boolean;
  turnId?: string;
};

const settleFromCompletion = (
  state: TurnState,
  parameters: unknown,
): Effect.Effect<ConversationSettlement, NodeRuntimeError> | undefined => {
  const completion = completedCodexTurn(parameters);
  if (completion === undefined || completion.id !== state.turnId) return;
  if (completion.status === "completed")
    return Effect.succeed({ responseText: state.lastText });
  return Effect.fail(
    makeNodeRuntimeError(
      state.limited ? "saturated" : "transport_failed",
      state.limited
        ? "The Codex account reached its usage limit."
        : `The Codex turn ended as ${completion.status}.`,
      state.limited,
    ),
  );
};

const observeTurnRecord = (
  state: TurnState,
  record: CodexRpcRecord,
): Effect.Effect<ConversationSettlement, NodeRuntimeError> | undefined => {
  if (record.kind !== "notification") return;
  const parameters: unknown = record.params;
  if (record.method === "item/completed") {
    const item = completedCodexItem(parameters);
    if (item?.type === "agentMessage" && item.text !== undefined)
      state.lastText = item.text;
    return;
  }
  if (record.method === "error") {
    if (isCodexUsageLimit(parameters)) state.limited = true;
    return;
  }
  return record.method === "turn/completed"
    ? settleFromCompletion(state, parameters)
    : undefined;
};

type TurnDeferreds = {
  readonly accepted: Deferred.Deferred<string, NodeRuntimeError>;
  readonly settled: Deferred.Deferred<ConversationSettlement, NodeRuntimeError>;
};

const turnRouteHandler =
  (state: TurnState, deferreds: TurnDeferreds, startId: number) =>
  (record: CodexRpcRecord): void => {
    if (record.kind === "response" && record.id === startId) {
      const accepted = startedCodexTurn(record.result);
      if (record.error !== undefined || accepted === undefined) {
        Deferred.doneUnsafe(
          deferreds.accepted,
          Effect.fail(
            makeNodeRuntimeError("frame_invalid", "Codex rejected the turn."),
          ),
        );
        return;
      }
      state.turnId = accepted.id;
      Deferred.doneUnsafe(deferreds.accepted, Effect.succeed(accepted.id));
      return;
    }
    const settlement = observeTurnRecord(state, record);
    if (settlement !== undefined)
      Deferred.doneUnsafe(deferreds.settled, settlement);
  };

type PromptContext = {
  readonly activation: ExecutorSessionActivationInput;
  readonly channel: CodexSessionChannel;
  readonly dependencies: CodexExecutorDependencies;
  /** A gateway keeps its own quotas, so its Connection records no limit. */
  readonly gateway: boolean;
  readonly items?: CodexItemStream;
  readonly threadId: string;
};

const recordAccountLimit = (context: PromptContext) =>
  context.channel
    .request({ method: "account/rateLimits/read", params: {} })
    .pipe(
      Effect.flatMap((limits) => {
        const limitedUntil = codexLimitResetAt(limits);
        return limitedUntil === undefined
          ? Effect.void
          : context.dependencies.recordLimit({
              connectionId: context.activation.executor.connectionId,
              limitedUntil,
            });
      }),
      Effect.catch(() => Effect.void),
    );

const recordLimit = (context: PromptContext) =>
  context.gateway ? Effect.void : recordAccountLimit(context);

/** The item stream reads every turn record before the turn's own handler. */
const observedBy =
  (
    items: CodexItemStream | undefined,
    handler: (record: CodexRpcRecord) => void,
  ) =>
  (record: CodexRpcRecord): void => {
    items?.observe(record);
    handler(record);
  };

const startTurn = (
  context: PromptContext,
  input: { readonly message: string; readonly requestId: string },
) => {
  const state: TurnState = { lastText: "", limited: false };
  const deferreds: TurnDeferreds = {
    accepted: Deferred.makeUnsafe(),
    settled: Deferred.makeUnsafe(),
  };
  const startId = context.channel.nextId();
  const handler = turnRouteHandler(state, deferreds, startId);
  const route = context.channel.route({
    budget: codexTurnBudget,
    onFailure: (failure) => {
      Deferred.doneUnsafe(deferreds.accepted, failure);
      Deferred.doneUnsafe(deferreds.settled, failure);
    },
    onRecord: observedBy(context.items, handler),
  });
  context.channel.send({
    id: startId,
    method: "turn/start",
    params: {
      input: [{ text: input.message, type: "text" }],
      threadId: context.threadId,
    },
  });
  return { deferreds, route, state };
};

const prompt = Effect.fn("CodexSession.prompt")(function* (
  context: PromptContext,
  input: { readonly message: string; readonly requestId: string },
): Effect.fn.Return<ConversationPromptRun, NodeRuntimeError> {
  const turn = startTurn(context, input);
  const turnId = yield* Deferred.await(turn.deferreds.accepted).pipe(
    Effect.onError(() => Effect.sync(turn.route.release)),
  );
  return {
    interrupt: Effect.sync(() => {
      context.channel.send({
        id: context.channel.nextId(),
        method: "turn/interrupt",
        params: { threadId: context.threadId, turnId },
      });
    }),
    requestId: input.requestId,
    settled: Deferred.await(turn.deferreds.settled).pipe(
      Effect.ensuring(Effect.sync(turn.route.release)),
      Effect.tapError(() =>
        turn.state.limited ? recordLimit(context) : Effect.void,
      ),
    ),
  };
});

type LaunchFor = (
  disabledMcpServers: readonly string[],
  sessionCredential?: Readonly<Record<string, string>>,
) => ReturnType<typeof codexSessionLaunch>;

/** A short-lived app-server names the MCP servers; no thread starts them. */
const discoverMcpServers = (input: OpenInput, launchFor: LaunchFor) =>
  Effect.scoped(
    Effect.gen(function* () {
      const owned = yield* acquireCodexSessionProcess(
        input.dependencies.manager,
        launchFor([]),
      );
      const channel = new CodexSessionChannel(owned.transport);
      yield* handshake(channel, input.dependencies.maiaVersion);
      return yield* listCodexMcpServerNames(channel);
    }),
  );

/** The Session's own credential for its real launch, in the launch's scope. */
const launchCredential = (input: OpenInput) =>
  input.dependencies.sessionCredential?.(input.activation.sessionId) ??
  Effect.succeed({});

const launchCodexProcess = Effect.fn("CodexSession.launch")(function* (
  input: OpenInput,
) {
  const { connection, gateway } = yield* requireCodexConnection(input);
  const resolved = yield* input.dependencies.resolveExecutable();
  const leasedPorts = yield* input.dependencies.leasedPorts?.(
    input.activation.sessionId,
  ) ?? Effect.succeed([]);
  const launchFor: LaunchFor = (disabledMcpServers, sessionCredential) =>
    codexSessionLaunch({
      activation: input.activation,
      base: input.dependencies.environment,
      connection,
      disabledMcpServers,
      executable: resolved.executable,
      ...(gateway === undefined ? {} : { gateway }),
      leasedPorts,
      prefixArguments: resolved.prefixArguments,
      readDenials: input.dependencies.readDenials ?? [],
      sessionCredential: sessionCredential ?? {},
    });
  const mcpServers = yield* discoverMcpServers(input, launchFor);
  // The discovery app-server above starts no thread and gets no credential.
  const owned = yield* acquireCodexSessionProcess(
    input.dependencies.manager,
    launchFor(mcpServers, yield* launchCredential(input)),
  );
  return { gateway: gateway !== undefined, owned };
});

const promptContext = ({
  channel,
  gateway,
  input: { items, ...input },
  threadId,
}: {
  readonly channel: CodexSessionChannel;
  readonly gateway: boolean;
  readonly input: OpenInput;
  readonly threadId: string;
}): PromptContext => ({
  ...input,
  channel,
  gateway,
  ...(items === undefined ? {} : { items: new CodexItemStream(items) }),
  threadId,
});

/** Opens one Codex app-server thread for a durable Maia Session. */
export const openCodexConversation = Effect.fn("CodexSession.open")(function* (
  input: OpenInput,
): Effect.fn.Return<SessionConversation, NodeRuntimeError, Scope.Scope> {
  const { gateway, owned } = yield* launchCodexProcess(input);
  const channel = new CodexSessionChannel(owned.transport);
  const executableVersion = yield* handshake(
    channel,
    input.dependencies.maiaVersion,
  );
  const threadId = yield* openThread(channel, input.activation);
  channel.startIdle();
  const context = promptContext({ channel, gateway, input, threadId });
  return {
    binding: { runtimeSessionId: threadId, runtimeThreadId: threadId },
    executableVersion,
    failure: channel.failure(),
    observe: owned.process.latestSnapshot.pipe(
      Effect.map((snapshot) => ({
        activity: channel.activity(),
        process: conversationProcessUsage(snapshot),
      })),
    ),
    prompt: (request) => prompt(context, request),
  };
});
