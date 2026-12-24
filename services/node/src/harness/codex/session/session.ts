import { mkdir } from "node:fs/promises";
import { isAbsolute } from "node:path";

import {
  type Connection,
  type FailureDetail,
  parseSessionCommandLine,
} from "@maiaos/protocol";
import {
  Clock,
  Deferred,
  Duration,
  Effect,
  Exit,
  FiberSet,
  type FileSystem,
  Option,
  Ref,
  type Scope,
} from "effect";

import { readRepositoryInstructions } from "../../../repository-files/index.js";
import {
  makeNodeRuntimeError,
  makeProviderUsageLimitError,
  NodeRuntimeError,
} from "../../../runtime/errors/index.js";
import {
  type ProcessResourceManagerService,
  processResourcePolicy,
} from "../../../runtime/process/resource/contract/index.js";
import { confirmLaunchDirectory } from "../../../runtime/start-directory/index.js";
import type { SecretStoreService } from "../../../secret-store/index.js";
import type { SessionItemSink } from "../../../session/stream/index.js";
import { workerSkillInjected } from "../../../worker-skill/index.js";
import {
  type ActivationPreparation,
  type BackgroundJobSink,
  type ConversationAttachment,
  conversationProcessUsage,
  type ConversationPromptRun,
  type ConversationSettlement,
  type ConversationTurnSettings,
  type ConversationWakeSink,
  declineFeedbackMessage,
  type ExecutorSessionActivationInput,
  type SessionConversation,
  type TurnSignalSink,
  type WorkerApprovalAsk,
  type WorkerApprovalOutcome,
  type WorkerApprovals,
} from "../../conversation/index.js";
import {
  type GatewayProxy,
  resolveProxiedGatewayLaunch,
} from "../../gateway/index.js";
import type { ExecutorHost } from "../../sandbox-host/index.js";
import {
  type CheckedFolder,
  denialSpellings,
  requireFoldersUnchanged,
  requireWorkerOutsideDenials,
  resolvedLocation,
  temporaryRootLocation,
} from "../../worker-folders/index.js";
import {
  prepareWorkerMcp,
  WORKER_MCP_SERVER,
  type WorkerCli,
  type WorkerMcpCredential,
} from "../../worker-mcp/index.js";
import {
  CODEX_QUESTION_METHOD,
  CodexFileChanges,
  codexHostApprovalAsk,
  codexHostApprovalResult,
  codexQuestionAsk,
  codexQuestionResult,
  isCodexHostApprovalMethod,
} from "../approvals/index.js";
import {
  CodexBackgroundCommands,
  codexBackgroundWake,
} from "../background-wake/index.js";
import { CodexItemStream, CodexTurnUsage } from "../items/index.js";
import { readCodexModelDefault } from "../models/index.js";
import { codexRejection } from "../rejection/index.js";
import {
  codexConfigBudget,
  type CodexRpcRecord,
  type CodexServerRequest,
  CodexSessionChannel,
  codexThreadHistoryBudget,
  codexTurnBudget,
} from "../session-channel/index.js";
import { codexMcpServerNames } from "../session-channel/index.js";
import {
  CODEX_WORKER_GIT_CONFIG,
  CODEX_WORKER_SKILL_INSTRUCTIONS,
  codexAdmittedMcpServers,
  codexHostApprovalPolicy,
  codexHostLaunch,
  codexInstructions,
  codexLaunchDirectory,
  codexProgramReads,
  codexSessionCacheDirectory,
  codexSessionGitConfigFile,
  codexSessionHomeDirectory,
  codexSessionLaunch,
  codexSessionTemporaryDirectory,
  codexSyncedSkillsInstructions,
  codexUntrustedFolders,
  type CodexWorkerProfile,
  type CodexWriteGrants,
} from "../session-launch/index.js";
import {
  codexErrorNotification,
  codexFailureDetail,
  codexHostThreadId,
  codexLimitResetAt,
  codexNotificationTurnId,
  codexSignal,
  codexThreadId,
  codexThreadSettings,
  codexTurnInput,
  completedCodexItem,
  completedCodexTurn,
  isCodexUsageLimit,
  requireCodexAccount,
  requireSupportedCodexVersion,
  startedCodexTurn,
  steeredCodexTurnId,
} from "../session-protocol/index.js";
import { acquireCodexSessionProcess } from "../transport/index.js";

export type CodexExecutorDependencies = {
  /**
   * Where a coding worker's approval requests and questions wait for a
   * person; without it, Maia declines every request.
   */
  readonly approvals?: WorkerApprovals;
  readonly environment: Readonly<NodeJS.ProcessEnv>;
  /**
   * What a Linux host gives the vendor's own sandbox; Session creation
   * refuses up front when it lacks a prerequisite. Absent elsewhere.
   */
  readonly executorHost?: Effect.Effect<ExecutorHost | undefined>;
  /** Creates and removes a coding Session's cache folder. */
  readonly fileSystem: FileSystem.FileSystem;
  /** Starts a gateway Session's model proxy; a gateway Session fails closed without it. */
  readonly gatewayProxy?: GatewayProxy;
  /** Ports the Session leases at launch; it never fails a launch. */
  readonly leasedPorts?: (
    sessionId: string,
  ) => Effect.Effect<readonly number[]>;
  readonly maiaVersion: string;
  readonly manager: ProcessResourceManagerService;
  /** The Node's platform; `process.platform` when omitted. */
  readonly platform?: NodeJS.Platform;
  readonly readConnection: (
    connectionId: string,
  ) => Effect.Effect<Connection, NodeRuntimeError>;
  /**
   * Paths no Session may read: the runtime directory and auth file. Codex's
   * own sandbox denies them through the Session's permission profile.
   */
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
  /** Where the conversation reports the commands Codex runs past their turn. */
  readonly background?: BackgroundJobSink;
  readonly dependencies: CodexExecutorDependencies;
  readonly items?: SessionItemSink;
  /** What the activation's preparation gave this launch. */
  readonly preparation?: ActivationPreparation;
  /** Where the conversation reports what Codex says about the running turn. */
  readonly signals?: TurnSignalSink;
  /** Where the conversation reports a background command that ended after its turn. */
  readonly wakes?: ConversationWakeSink;
  /**
   * A sandboxed worker's folders where the Node checked them, and the
   * spellings the activation gave them; the activation then names the
   * checked ones.
   */
  readonly workerFolders?: {
    readonly checked: readonly CheckedFolder[];
    readonly named: readonly string[];
  };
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
 * A host-authority Session runs on the user's own Codex configuration, so it
 * takes a system-default account: never a gateway or a Maia-managed account
 * folder. It reads no gateway key and makes no Session temp folder.
 */
const hostConnection = Effect.fn("CodexSession.hostConnection")(function* (
  input: OpenInput,
  connection: Connection,
) {
  if (codexHostApprovalPolicy(input.activation) === undefined)
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "configuration_invalid",
        "The Session's approval policy is not one the Codex app-server defines.",
      ),
    );
  if (connection.configRoot.kind !== "system-default")
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "configuration_invalid",
        "A host-authority Session runs on the user's own Codex configuration; use a system-default Connection.",
      ),
    );
  return { connection, gateway: undefined };
});

/**
 * The Session's Codex account, or its gateway through its own model proxy.
 * A disabled Connection, of either kind, fails closed.
 */
const requireCodexConnection = Effect.fn("CodexSession.requireConnection")(
  function* (input: OpenInput) {
    const connection = yield* input.dependencies.readConnection(
      input.activation.executor.connectionId,
    );
    if (
      (connection.executor !== "codex-cli" &&
        (input.activation.hostAuthority !== undefined ||
          connection.executor !== "gateway")) ||
      connection.state !== "enabled"
    )
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "configuration_invalid",
          "The Session's Codex connection is not enabled.",
        ),
      );
    if (input.activation.hostAuthority !== undefined)
      return yield* hostConnection(input, connection);
    const gateway = yield* resolveProxiedGatewayLaunch(connection, input);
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

/**
 * A host-authority thread names its sandbox and approval policy on every
 * start and resume, so no persisted thread setting or user configuration
 * decides them; Codex's response must match them.
 */
const hostPosture = (activation: ExecutorSessionActivationInput) =>
  activation.hostAuthority === undefined
    ? {}
    : {
        approvalPolicy: codexHostApprovalPolicy(activation),
        sandbox: "danger-full-access",
      };

const threadIdFrom = (activation: ExecutorSessionActivationInput) => {
  const policy = codexHostApprovalPolicy(activation);
  return (result: unknown) =>
    activation.hostAuthority === undefined
      ? codexThreadId(result)
      : codexHostThreadId(result, policy ?? "");
};

const threadRequest = (activation: ExecutorSessionActivationInput) => {
  const parameters = {
    cwd: codexLaunchDirectory(activation),
    ...hostPosture(activation),
  };
  const { request } = activation;
  return request.kind === "start" || request.empty === true
    ? { method: "thread/start", params: parameters }
    : {
        budget: codexThreadHistoryBudget,
        method: "thread/resume",
        params: { ...parameters, threadId: request.runtimeThreadId },
      };
};

/** The thread takes its approval policy from the launch's worker profile, or from the host posture. */
const openThread = Effect.fn("CodexSession.openThread")(function* (
  channel: CodexSessionChannel,
  activation: ExecutorSessionActivationInput,
) {
  yield* confirmLaunchDirectory(activation);
  const request = threadRequest(activation);
  const result = yield* channel.request(request);
  const threadId = yield* threadIdFrom(activation)(result);
  const settings = codexThreadSettings(result);
  const effort = settings?.reasoningEffort;
  const appliedEffort = yield* Ref.make<AppliedEffort | undefined>(
    typeof effort === "string" ? { value: effort } : undefined,
  );
  return {
    appliedEffort,
    ...(settings?.model === undefined ? {} : { openedModel: settings.model }),
    threadId,
  };
});

/**
 * How long Codex may keep retrying its model provider with no progress on
 * the turn before Maia fails the turn; Codex's own retries can run for
 * minutes against an endpoint that refuses connections.
 */
const RETRY_WINDOW = Duration.seconds(30);

/**
 * How long Codex has to confirm it stopped a turn. Without that confirmation
 * a turn Maia failed keeps an unknown outcome, and a turn a person stopped
 * ends with its worker. With `STOP_TEARDOWN_MS` and 5 s for a slow host, it
 * stays within the SDK's `TURN_INTERRUPT_DEADLINE_MS`, so the Node answers
 * a person's interrupt first.
 */
export const STOP_WINDOW_MS = 6900;

/**
 * The longest a stopped worker's process tree has to end before the interrupt
 * answers: the process host's own wait for its helper's cleanup proof, so this
 * deadline never cuts that wait short.
 */
export const STOP_TEARDOWN_MS =
  processResourcePolicy.hostCleanupWaitMilliseconds;

const STOP_WINDOW = Duration.millis(STOP_WINDOW_MS);

const FORCED_STOP =
  "Codex did not stop the turn within the stop window; Maia stopped its worker.";

export type TurnState = {
  /** Done when Maia fails a turn Codex still runs, such as a refused key. */
  readonly declared: Deferred.Deferred<FailureDetail>;
  /** Codex sent this turn's `turn/completed`. */
  ended: boolean;
  /** The failure Codex reported before it ended the turn. */
  failure?: FailureDetail;
  /** The error Maia stopped the worker with once the stop window ran out. */
  forcedStop?: NodeRuntimeError;
  /** Requests waiting on a person; while one waits, no retry window runs. */
  held: number;
  lastText: string;
  limited: boolean;
  /** The model the Session names, so a refusal of it says which. */
  readonly model?: string;
  /** Done when the running retry window ends because the turn progressed. */
  progressed: Deferred.Deferred<void>;
  replayable: boolean;
  /** Codex retried since the turn last progressed. */
  retried: boolean;
  /** Done at the first retry after progress: a retry window starts. */
  retrying: Deferred.Deferred<void>;
  /** Done when a person asks Codex to stop the turn. */
  readonly stopped: Deferred.Deferred<void>;
  /** When the stop window ends, from the first wait on Codex's stop. */
  stopUntil?: number;
  turnId?: string;
  /** The conversation's usage count, which reads every turn record first. */
  readonly usage: CodexTurnUsage;
};

/** A turn Codex said it failed: definite, with Codex's reason in Maia's words. */
const codexTurnFailure = (failure: FailureDetail): NodeRuntimeError =>
  new NodeRuntimeError({
    code:
      failure.code === "authentication_failed"
        ? "authentication_failed"
        : "transport_failed",
    failure,
    message: failure.message,
    retryable: false,
  });

/** The turn's own error first; an earlier `error` notification otherwise. */
const completionFailure = (
  state: TurnState,
  completion: NonNullable<ReturnType<typeof completedCodexTurn>>,
): FailureDetail =>
  completion.error === undefined || completion.error === null
    ? (state.failure ?? codexFailureDetail(completion.error, state.model))
    : codexFailureDetail(completion.error, state.model);

const codexUsageLimitFailure = (replayable: boolean) =>
  Effect.fail(makeProviderUsageLimitError("codex", { replayable }));

const settleFromCompletion = (
  state: TurnState,
  parameters: unknown,
): Effect.Effect<ConversationSettlement, NodeRuntimeError> | undefined => {
  const completion = completedCodexTurn(parameters);
  if (completion === undefined || completion.id !== state.turnId) return;
  if (completion.status === "completed") {
    const tokenUsage = state.usage.settlement();
    return Effect.succeed({
      ...(state.model === undefined ? {} : { model: state.model }),
      responseText: state.lastText,
      ...(tokenUsage === undefined ? {} : { tokenUsage }),
    });
  }
  if (
    completion.status === "failed" &&
    (isCodexUsageLimit(completion) ||
      (completion.error == undefined && state.limited))
  )
    return codexUsageLimitFailure(state.replayable);
  if (completion.status === "failed")
    return Effect.fail(codexTurnFailure(completionFailure(state, completion)));
  return Effect.fail(
    makeNodeRuntimeError(
      "transport_failed",
      `The Codex turn ended as ${completion.status}.`,
    ),
  );
};

/**
 * Codex retries a lost provider connection on its own; a credential Codex
 * says the provider refused never recovers, so Maia fails the turn at once.
 */
const observeCodexError = (state: TurnState, parameters: unknown): void => {
  if (isCodexUsageLimit(parameters)) {
    state.limited = true;
    return;
  }
  const reported = codexErrorNotification(parameters, state.model);
  if (reported === undefined) return;
  state.limited = false;
  state.failure = reported.failure;
  if (!reported.willRetry) return;
  if (reported.refusedCredential) {
    Deferred.doneUnsafe(state.declared, Effect.succeed(reported.failure));
    return;
  }
  if (state.retried || state.held > 0) return;
  state.retried = true;
  Deferred.doneUnsafe(state.retrying, Effect.void);
};

/** Progress ends the running retry window; the next retry starts a new one. */
const markProgress = (state: TurnState): void => {
  if (!state.retried) return;
  state.retried = false;
  Deferred.doneUnsafe(state.progressed, Effect.void);
  state.progressed = Deferred.makeUnsafe();
  state.retrying = Deferred.makeUnsafe();
};

const itemCanReplay = (parameters: unknown): boolean => {
  const item = completedCodexItem(parameters);
  return (
    item !== undefined &&
    ["agentMessage", "reasoning", "userMessage"].includes(item.type)
  );
};

const observeTurnRecord = (
  state: TurnState,
  record: CodexRpcRecord,
): Effect.Effect<ConversationSettlement, NodeRuntimeError> | undefined => {
  if (record.kind !== "notification") return;
  const parameters: unknown = record.params;
  if (record.method === "error") {
    observeCodexError(state, parameters);
    return;
  }
  if (record.method === "turn/completed") {
    const settlement = settleFromCompletion(state, parameters);
    if (settlement !== undefined) state.ended = true;
    return settlement;
  }
  if (
    (record.method === "item/started" || record.method === "item/completed") &&
    !itemCanReplay(parameters)
  )
    state.replayable = false;
  markProgress(state);
  if (record.method === "item/completed") {
    const item = completedCodexItem(parameters);
    if (item?.type === "agentMessage" && item.text !== undefined)
      state.lastText = item.text;
  }
  return;
};

/** The failure classes Codex keeps retrying: a lost connection, a 429 or a 5xx. */
const RETRIED_FAILURES: ReadonlySet<string> = new Set([
  "connection_failed",
  "provider_unavailable",
  "rate_limited",
]);

/** Why Codex kept retrying: its last retried class, or a lost connection. */
const retriedFailure = (state: TurnState): FailureDetail =>
  state.failure !== undefined && RETRIED_FAILURES.has(state.failure.code)
    ? state.failure
    : {
        code: "connection_failed",
        message: "Codex could not reach the model provider.",
      };

/**
 * Declares the turn failed once a whole retry window passed from the first
 * retry after the turn last progressed; progress ends the window at once.
 * The declaration is the turn's, so a person's interrupt that waits on the
 * turn again goes straight to the same stop window.
 */
const retryDeadline = (state: TurnState): Effect.Effect<FailureDetail> =>
  Effect.suspend(() => {
    const { progressed, retrying } = state;
    return Deferred.await(retrying).pipe(
      Effect.andThen(
        Effect.raceFirst(
          Effect.sleep(RETRY_WINDOW).pipe(Effect.as(true)),
          Deferred.await(progressed).pipe(Effect.as(false)),
        ),
      ),
    );
  }).pipe(
    Effect.flatMap((expired) =>
      expired
        ? Effect.sync(() => {
            Deferred.doneUnsafe(
              state.declared,
              Effect.succeed(retriedFailure(state)),
            );
          }).pipe(Effect.andThen(Deferred.await(state.declared)))
        : retryDeadline(state),
    ),
  );

type TurnDeferreds = {
  readonly accepted: Deferred.Deferred<string, NodeRuntimeError>;
  readonly settled: Deferred.Deferred<ConversationSettlement, NodeRuntimeError>;
  /** Steers waiting for Codex's answer, by the ID of their `turn/steer` request. */
  readonly steers: Map<number, Deferred.Deferred<void, NodeRuntimeError>>;
};

/** Codex's answer to a `turn/steer`: the running turn took the input, or a rejection. */
const steerAnswer = (
  state: TurnState,
  record: Extract<CodexRpcRecord, { readonly kind: "response" }>,
): Effect.Effect<void, NodeRuntimeError> => {
  if (record.error !== undefined)
    return codexRejection("turn/steer", record.error);
  return steeredCodexTurnId(record.result) === state.turnId
    ? Effect.void
    : Effect.fail(
        makeNodeRuntimeError(
          "frame_invalid",
          "Codex did not steer the running turn.",
        ),
      );
};

/** Codex's answer to `turn/start`: the accepted turn's ID, or a rejection. */
const acceptStart = (
  state: TurnState,
  deferreds: TurnDeferreds,
  record: Extract<CodexRpcRecord, { readonly kind: "response" }>,
): void => {
  const accepted = startedCodexTurn(record.result);
  if (record.error !== undefined || accepted === undefined) {
    Deferred.doneUnsafe(
      deferreds.accepted,
      record.error === undefined
        ? Effect.fail(
            makeNodeRuntimeError("frame_invalid", "Codex rejected the turn."),
          )
        : codexRejection("turn/start", record.error),
    );
    return;
  }
  state.turnId = accepted.id;
  Deferred.doneUnsafe(deferreds.accepted, Effect.succeed(accepted.id));
};

/**
 * Codex answers `thread/compact/start` with an empty result and names the
 * compaction's turn in the `turn/started` that follows it.
 */
const acceptCompaction = (
  state: TurnState,
  deferreds: TurnDeferreds,
  record: CodexRpcRecord,
): boolean => {
  if (record.kind !== "notification" || record.method !== "turn/started")
    return false;
  const started = startedCodexTurn(record.params);
  if (state.turnId !== undefined || started === undefined) return false;
  state.turnId = started.id;
  Deferred.doneUnsafe(deferreds.accepted, Effect.succeed(started.id));
  return true;
};

const turnRouteHandler =
  (
    state: TurnState,
    deferreds: TurnDeferreds,
    start: { readonly compaction: boolean; readonly id: number },
  ) =>
  (record: CodexRpcRecord): void => {
    const steer =
      record.kind === "response" ? deferreds.steers.get(record.id) : undefined;
    if (record.kind === "response" && steer !== undefined) {
      Deferred.doneUnsafe(steer, steerAnswer(state, record));
      return;
    }
    if (record.kind === "response" && record.id === start.id) {
      if (
        !start.compaction ||
        record.error !== undefined ||
        startedCodexTurn(record.result) !== undefined
      )
        acceptStart(state, deferreds, record);
      return;
    }
    if (start.compaction && acceptCompaction(state, deferreds, record)) return;
    const settlement = observeTurnRecord(state, record);
    if (settlement !== undefined)
      Deferred.doneUnsafe(deferreds.settled, settlement);
  };

type AppliedEffort = {
  readonly defaultFor?: string;
  readonly value: string;
};

type OpenThread = Effect.Success<ReturnType<typeof openThread>>;

type PromptContext = OpenThread & {
  readonly activation: ExecutorSessionActivationInput;
  readonly channel: CodexSessionChannel;
  /** The commands of running turns, and those that outlived their turn. */
  readonly commands: CodexBackgroundCommands;
  readonly dependencies: CodexExecutorDependencies;
  /** The Codex turns this conversation already ended, newest last. */
  readonly endedTurns: Set<string>;
  /** The running turn's patches, so a host Session's patch approval shows its patch. */
  readonly files: CodexFileChanges;
  /** A gateway keeps its own quotas, so its Connection records no limit. */
  readonly gateway: boolean;
  readonly items?: CodexItemStream;
  /** The waits of the running turn's requests; a turn's end interrupts them. */
  readonly requests: {
    readonly clear: Effect.Effect<void>;
    readonly run: (effect: Effect.Effect<void>) => void;
  };
  /** Where the turn reports what Codex says about its signal, when recorded. */
  readonly signals?: TurnSignalSink;
  /** Where the Session's stream shows approval requests, when it streams. */
  readonly sink?: OpenInput["items"];
  /** The ended turns Maia asked Codex to stop; their commands' late ends wake nothing. */
  readonly stoppedTurns: Set<string>;
  /** Ends the worker's process tree and waits, at most the teardown bound, for it to end. */
  readonly stopWorker: Effect.Effect<void>;
  readonly usage: CodexTurnUsage;
  readonly wakes?: ConversationWakeSink;
};

/**
 * Ends the background job a command's late end names and reports the wake
 * it owes the Session, if any; a command no wake reports holds no wait.
 */
const reportBackgroundEnd = (
  context: PromptContext,
  record: CodexRpcRecord,
): void => {
  if (record.kind !== "notification") return;
  const turnId = codexNotificationTurnId(record.params);
  const key =
    turnId !== undefined && context.endedTurns.has(turnId)
      ? context.commands.ended(record, context.stoppedTurns.has(turnId))
      : undefined;
  const wake = codexBackgroundWake(record, {
    ended: context.endedTurns,
    stopped: context.stoppedTurns,
  });
  if (wake !== undefined && context.wakes !== undefined)
    context.wakes({ ...wake, ...(key === undefined ? {} : { jobIds: [key] }) });
  else if (key !== undefined) context.commands.release([key]);
};

const readAccountLimit = (context: PromptContext) =>
  context.channel
    .request({
      method: "account/rateLimits/read",
      params: {},
      quiet: true,
    })
    .pipe(
      Effect.map(codexLimitResetAt),
      Effect.tap((limitedUntil) =>
        limitedUntil === undefined
          ? Effect.void
          : context.dependencies
              .recordLimit({
                connectionId: context.activation.executor.connectionId,
                limitedUntil,
              })
              .pipe(Effect.ignore),
      ),
      Effect.catch(() => Effect.undefined),
    );

const enrichUsageLimit = (context: PromptContext, error: NodeRuntimeError) => {
  const usageLimit = error.usageLimit;
  if (usageLimit === undefined || context.gateway) return Effect.fail(error);
  return readAccountLimit(context).pipe(
    Effect.flatMap((resetAt) =>
      Effect.fail(
        resetAt === undefined
          ? error
          : makeProviderUsageLimitError("codex", {
              ...usageLimit,
              resetAt,
            }),
      ),
    ),
  );
};

/**
 * A record another turn sent, such as a late event of a turn Maia already
 * ended, never reaches this turn's state, items or patches.
 */
const isStaleRecord = (
  context: PromptContext,
  state: TurnState,
  record: CodexRpcRecord,
): boolean => {
  if (record.kind !== "notification") return false;
  const turnId = codexNotificationTurnId(record.params);
  if (turnId === undefined) return false;
  return state.turnId === undefined
    ? context.endedTurns.has(turnId)
    : turnId !== state.turnId;
};

/**
 * Reports a turn notification's signal, then hands the record on. A
 * compaction that ends in a turn `/compact` started is `manual`.
 */
const reportingSignals =
  (
    context: PromptContext,
    turn: { readonly compaction: boolean; readonly id: string },
    handler: (record: CodexRpcRecord) => void,
  ) =>
  (record: CodexRpcRecord): void => {
    const report =
      record.kind === "notification"
        ? codexSignal(record.method, record.params, {
            compaction: turn.compaction,
            threadId: context.threadId,
          })
        : undefined;
    if (report !== undefined) context.signals?.(turn.id, report);
    handler(record);
  };

/** The usage count, then the item stream, read every turn record before the turn's own handler. */
const observedBy =
  (
    context: PromptContext,
    state: TurnState,
    handler: (record: CodexRpcRecord) => void,
  ) =>
  (record: CodexRpcRecord): void => {
    if (isStaleRecord(context, state, record)) {
      reportBackgroundEnd(context, record);
      return;
    }
    context.usage.observe(record);
    context.items?.observe(record);
    if (record.kind === "notification") {
      context.files.observe(record.method, record.params);
      context.commands.observe(record);
    }
    handler(record);
  };

/**
 * Holding and answering a request are progress; no window runs between. The
 * count rises when the wait starts and falls when it ends for any reason. A
 * wait that never starts, because its fiber set closed, never counts.
 */
export const whileHeld = (state: TurnState, wait: Effect.Effect<void>) =>
  Effect.acquireUseRelease(
    Effect.sync(() => {
      state.held += 1;
      markProgress(state);
    }),
    () => wait,
    () =>
      Effect.sync(() => {
        state.held -= 1;
        markProgress(state);
      }),
  );

type HeldRequest = {
  /** What a person reads; none declines the request without asking. */
  readonly ask?: WorkerApprovalAsk;
  readonly result: (outcome?: WorkerApprovalOutcome) => unknown;
};

const held = (
  ask: undefined | WorkerApprovalAsk,
  result: HeldRequest["result"],
): HeldRequest => (ask === undefined ? { result } : { ask, result });

/**
 * What Maia holds of one app-server request: a question, or on a
 * host-authority Session a command or patch approval; nothing for any other
 * request, which the channel declines.
 */
const heldRequest = (
  context: PromptContext,
  turnId: string,
  { method, params }: CodexServerRequest,
): HeldRequest | undefined => {
  const { activation, files } = context;
  const base = {
    executor: "codex-cli" as const,
    sessionId: activation.sessionId,
    turnId,
    workspaceId: activation.workspaceId,
  };
  if (method === CODEX_QUESTION_METHOD)
    return held(codexQuestionAsk(params, base), (outcome) =>
      codexQuestionResult(params, outcome),
    );
  if (
    activation.hostAuthority === undefined ||
    !isCodexHostApprovalMethod(method)
  )
    return undefined;
  return held(
    codexHostApprovalAsk(method, params, { base, files }),
    codexHostApprovalResult,
  );
};

/**
 * Codex's reply to a request is accept or decline alone, so a decline's
 * feedback follows as a `turn/steer` into the same turn. Its answer is not
 * awaited: a turn that already ended keeps the decline unchanged.
 */
const steerFeedback = (
  context: PromptContext,
  state: TurnState,
  outcome?: WorkerApprovalOutcome,
): void => {
  const message = declineFeedbackMessage(outcome);
  if (message === undefined || state.turnId === undefined || state.ended)
    return;
  state.replayable = false;
  context.channel.send(
    steerRequest(context, {
      id: context.channel.nextId(),
      message,
      turnId: state.turnId,
    }),
  );
};

/**
 * Holds one approval request or question of the running turn for a person
 * and answers the app-server with the decision. A request no person can
 * read, or any failure, declines. No retry window runs while a person decides.
 */
const holdRequest =
  (context: PromptContext, state: TurnState, turnId: string) =>
  (request: CodexServerRequest): boolean => {
    const { activation, channel, dependencies, requests, sink } = context;
    // A reading worker never asks: whatever it requests, the channel declines.
    // A host-authority Session runs with full access, whatever its access.
    const approvals =
      activation.access === "write" || activation.hostAuthority !== undefined
        ? dependencies.approvals
        : undefined;
    const held = heldRequest(context, turnId, request);
    if (approvals === undefined || held === undefined) return false;
    const answer = (outcome?: WorkerApprovalOutcome) =>
      Effect.sync(() => {
        channel.respond(request.id, held.result(outcome));
        steerFeedback(context, state, outcome);
      });
    requests.run(
      whileHeld(
        state,
        held.ask === undefined
          ? answer()
          : approvals.ask(held.ask, sink).pipe(Effect.flatMap(answer)),
      ),
    );
    return true;
  };

type PromptInput = {
  readonly attachments?: readonly ConversationAttachment[];
  readonly message: string;
  readonly requestId: string;
  readonly settings?: ConversationTurnSettings;
  readonly turnId: string;
};

export const freshTurnState = (
  usage: CodexTurnUsage = new CodexTurnUsage(),
  model?: string,
): TurnState => ({
  declared: Deferred.makeUnsafe(),
  ended: false,
  held: 0,
  lastText: "",
  limited: false,
  replayable: true,
  ...(model === undefined ? {} : { model }),
  progressed: Deferred.makeUnsafe(),
  retried: false,
  retrying: Deferred.makeUnsafe(),
  stopped: Deferred.makeUnsafe(),
  usage,
});

/** The model the turn runs: what the Session holds now, else its launch model. */
const turnModel = (context: PromptContext, input: PromptInput) =>
  input.settings?.model ?? context.activation.executor.model;

/**
 * A concrete effort on a turn persists in the thread. Clearing it in Maia
 * means explicitly sending the model's default from this account's catalogue.
 */
const effortFor = Effect.fn("CodexSession.effortFor")(function* (
  context: PromptContext,
  input: PromptInput,
) {
  const explicit =
    input.settings === undefined
      ? context.activation.executor.effort
      : input.settings.effort;
  if (explicit !== undefined) return { value: explicit };
  if (input.settings?.useDefaultEffort !== true) return;

  const applied = yield* Ref.get(context.appliedEffort);
  const model = turnModel(context, input) ?? context.openedModel;
  if (model !== undefined && applied?.defaultFor === model) return;
  const value = yield* readCodexModelDefault(context.channel, model);
  return { ...(model === undefined ? {} : { defaultFor: model }), value };
});

type StartRequest = {
  readonly effort?: AppliedEffort;
  readonly rpc: { readonly method: string; readonly params: object };
};

const reviewRequest = (threadId: string, instructions?: string) => ({
  method: "review/start",
  params: {
    delivery: "inline",
    target:
      instructions === undefined
        ? { type: "uncommittedChanges" }
        : { instructions, type: "custom" },
    threadId,
  },
});

/** Native review and compaction have their own requests. Normal turns carry the Session's settings. */
const startRequest = Effect.fn("CodexSession.startRequest")(function* (
  context: PromptContext,
  input: PromptInput,
): Effect.fn.Return<StartRequest, NodeRuntimeError> {
  const { threadId } = context;
  const command = parseSessionCommandLine(input.message);
  if (command?.name === "compact")
    return { rpc: { method: "thread/compact/start", params: { threadId } } };
  if (command?.name === "review")
    return { rpc: reviewRequest(threadId, command.arguments) };
  const effort = yield* effortFor(context, input);
  const model = input.settings?.model;
  return {
    ...(effort === undefined ? {} : { effort }),
    rpc: {
      method: "turn/start",
      params: {
        ...(effort === undefined ? {} : { effort: effort.value }),
        input: codexTurnInput(input.message, input.attachments),
        ...(model === undefined ? {} : { model }),
        threadId,
      },
    },
  };
});

const freshDeferreds = (): TurnDeferreds => ({
  accepted: Deferred.makeUnsafe(),
  settled: Deferred.makeUnsafe(),
  steers: new Map(),
});

const startTurn = (
  context: PromptContext,
  input: PromptInput,
  rpc: StartRequest["rpc"],
) => {
  context.usage.begin();
  const state = freshTurnState(context.usage, turnModel(context, input));
  const deferreds = freshDeferreds();
  const startId = context.channel.nextId();
  const compaction = isCompaction(input.message);
  const handler = reportingSignals(
    context,
    { compaction, id: input.turnId },
    turnRouteHandler(state, deferreds, { compaction, id: startId }),
  );
  const route = context.channel.route({
    budget: codexTurnBudget,
    onFailure: (failure) => {
      Deferred.doneUnsafe(deferreds.accepted, failure);
      Deferred.doneUnsafe(deferreds.settled, failure);
    },
    onRecord: observedBy(context, state, handler),
    onRequest: holdRequest(context, state, input.turnId),
  });
  context.channel.send({ id: startId, ...rpc });
  return { deferreds, route, state };
};

/** The conversation keeps the last 16 ended turn IDs to drop their late records. */
const ENDED_TURNS_KEPT = 16;

const rememberEnded = (context: PromptContext, turnId: string | undefined) => {
  if (turnId === undefined) return;
  context.endedTurns.add(turnId);
  context.commands.turnEnded(turnId);
  const [oldest] = context.endedTurns;
  if (context.endedTurns.size > ENDED_TURNS_KEPT && oldest !== undefined) {
    context.endedTurns.delete(oldest);
    context.stoppedTurns.delete(oldest);
  }
};

/** A turn's end denies the requests it left open. */
const endTurn = (
  context: PromptContext,
  turn: { readonly route: { release: () => void }; readonly state: TurnState },
) =>
  Effect.sync(() => {
    turn.route.release();
    rememberEnded(context, turn.state.turnId);
  }).pipe(
    Effect.andThen(context.requests.clear),
    Effect.andThen(
      Effect.sync(() => {
        context.files.clear();
      }),
    ),
  );

/**
 * The rest of the one stop window: a person's interrupt while Maia already
 * waits on Codex's stop never starts a second, full window.
 */
const stopWindowLeft = (state: TurnState) =>
  Effect.map(Clock.currentTimeMillis, (now) => {
    state.stopUntil ??= now + Duration.toMillis(STOP_WINDOW);
    return Duration.millis(Math.max(0, state.stopUntil - now));
  });

/**
 * A turn the stop window ran out on. When a person asked to stop it, the
 * conversation ends too, so its worker ends and the Session recovers for its
 * next turn.
 */
const stopExpired = (
  context: PromptContext,
  state: TurnState,
  error: NodeRuntimeError,
) =>
  Effect.suspend(() =>
    Deferred.isDoneUnsafe(state.stopped)
      ? Effect.sync(() => {
          state.forcedStop ??= error;
          context.channel.end(error);
        }).pipe(Effect.andThen(context.stopWorker), Effect.uninterruptible)
      : Effect.void,
  ).pipe(Effect.andThen(Effect.fail(error)));

/** Codex's own end of the turn within the rest of the stop window, if it comes. */
const settledInWindow = (turn: ReturnType<typeof startTurn>) =>
  stopWindowLeft(turn.state).pipe(
    Effect.flatMap((left) =>
      Deferred.await(turn.deferreds.settled).pipe(
        Effect.timeoutOption(left),
        // A worker that exits because Maia stopped it ends the turn with
        // Maia's stop, not a transport failure, whichever wait sees it first.
        Effect.mapError((error) => turn.state.forcedStop ?? error),
      ),
    ),
  );

/**
 * After Maia failed a turn Codex still runs, Codex has the stop window to
 * confirm it stopped: then the failure is definite, or a turn Codex finished
 * after all completed. Without that, its outcome stays unknown.
 */
const stopDeclared = (
  context: PromptContext,
  turn: ReturnType<typeof startTurn>,
  failure: FailureDetail,
): Effect.Effect<ConversationSettlement, NodeRuntimeError> =>
  settledInWindow(turn).pipe(
    Effect.result,
    Effect.flatMap((ended) => {
      if (ended._tag === "Success" && ended.success._tag === "Some")
        return Effect.succeed(ended.success.value);
      // Codex's own end of the turn confirms the stop; a channel or process
      // failure keeps its own, unknown, outcome.
      if (ended._tag === "Failure")
        return Effect.fail(
          turn.state.ended ? codexTurnFailure(failure) : ended.failure,
        );
      return stopExpired(
        context,
        turn.state,
        new NodeRuntimeError({
          code: "deadline_exceeded",
          failure,
          message: `${failure.message} Codex did not confirm it stopped the turn.`,
          retryable: false,
        }),
      );
    }),
  );

/** A person's stop: Codex's own end of the turn within the stop window, or none. */
const stopAsked = (
  context: PromptContext,
  turn: ReturnType<typeof startTurn>,
): Effect.Effect<ConversationSettlement, NodeRuntimeError> =>
  settledInWindow(turn).pipe(
    Effect.flatMap((ended) =>
      ended._tag === "Some"
        ? Effect.succeed(ended.value)
        : stopExpired(
            context,
            turn.state,
            makeNodeRuntimeError("deadline_exceeded", FORCED_STOP),
          ),
    ),
  );

/**
 * What comes first: Codex's own settlement, Maia's failure once Codex keeps
 * retrying without progress or retries a refused credential, or a person's
 * stop.
 */
const firstEnd = (turn: ReturnType<typeof startTurn>) =>
  Effect.raceFirst(
    Effect.map(
      Deferred.await(turn.deferreds.settled).pipe(Effect.exit),
      (exit) => ({ exit, kind: "settled" }) as const,
    ),
    Effect.raceFirst(
      Effect.map(
        Deferred.await(turn.state.declared).pipe(
          Effect.raceFirst(retryDeadline(turn.state)),
        ),
        (failure) => ({ failure, kind: "declared" }) as const,
      ),
      Effect.as(Deferred.await(turn.state.stopped), {
        kind: "stopped",
      } as const),
    ),
  );

/** The turn's end, once Codex confirms it or the stop window runs out. */
const turnSettled = (
  context: PromptContext,
  turn: ReturnType<typeof startTurn>,
  interrupt: Effect.Effect<void>,
) =>
  firstEnd(turn).pipe(
    Effect.flatMap((ended) => {
      if (ended.kind === "settled") return ended.exit;
      if (ended.kind === "stopped") return stopAsked(context, turn);
      return interrupt.pipe(
        Effect.andThen(stopDeclared(context, turn, ended.failure)),
      );
    }),
    Effect.ensuring(endTurn(context, turn)),
    Effect.catch((error) => enrichUsageLimit(context, error)),
  );

/**
 * Hands a message to the running turn with `turn/steer` and waits for Codex's
 * answer. Codex keeps the turn's in-flight work and ends it once, so Maia
 * sends no interrupt and starts no turn. A rejection fails the steer with
 * nothing recorded; a turn that ends before Codex answers leaves the outcome
 * unknown, since Codex may have taken the input first.
 */
type SteerAnswer = Deferred.Deferred<void, NodeRuntimeError>;

/**
 * Codex's answer to one steer, or an unknown outcome once the turn ends
 * first; an answer that came with the turn's end wins.
 */
const awaitSteerAnswer = (
  answer: SteerAnswer,
  settled: TurnDeferreds["settled"],
): Effect.Effect<void, NodeRuntimeError> =>
  Effect.raceFirst(
    Deferred.await(answer),
    Deferred.await(settled).pipe(
      Effect.exit,
      Effect.andThen(
        Effect.suspend(() =>
          Deferred.isDoneUnsafe(answer)
            ? Deferred.await(answer)
            : Effect.fail(
                makeNodeRuntimeError(
                  "outcome_unknown",
                  "The Codex turn ended before it answered the steer.",
                ),
              ),
        ),
      ),
    ),
  );

/** The `turn/steer` request that names the running turn Codex must still hold. */
const steerRequest = (
  context: PromptContext,
  steer: {
    readonly id: number;
    readonly message: string;
    readonly turnId: string;
  },
) => ({
  id: steer.id,
  method: "turn/steer",
  params: {
    expectedTurnId: steer.turnId,
    input: codexTurnInput(steer.message),
    threadId: context.threadId,
  },
});

const steerTurn = (
  context: PromptContext,
  turn: ReturnType<typeof startTurn>,
  turnId: string,
) =>
  Effect.fn("CodexSession.steer")(function* (
    message: string,
  ): Effect.fn.Return<void, NodeRuntimeError> {
    const { settled, steers } = turn.deferreds;
    if (Deferred.isDoneUnsafe(settled))
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "storage_conflict",
          "The Codex turn already ended: send a turn to the Session instead of steering.",
        ),
      );
    const id = context.channel.nextId();
    turn.state.replayable = false;
    const answer: SteerAnswer = Deferred.makeUnsafe();
    steers.set(id, answer);
    context.channel.send(steerRequest(context, { id, message, turnId }));
    return yield* awaitSteerAnswer(answer, settled).pipe(
      Effect.ensuring(Effect.sync(() => steers.delete(id))),
    );
  });

const isCompaction = (message: string) =>
  parseSessionCommandLine(message)?.name === "compact";

/** Codex compacts the whole thread; it takes no instructions as Claude Code's `/compact` does. */
const instructedCompaction = (message: string) =>
  isCompaction(message) &&
  parseSessionCommandLine(message)?.arguments !== undefined;

/** Asks Codex to stop its turn `turnId`, whose settlement then reads as stopped. */
const interruptTurn = (context: PromptContext, turnId: string) =>
  Effect.sync(() => {
    context.stoppedTurns.add(turnId);
    context.channel.send({
      id: context.channel.nextId(),
      method: "turn/interrupt",
      params: { threadId: context.threadId, turnId },
    });
  });

const prompt = Effect.fn("CodexSession.prompt")(function* (
  context: PromptContext,
  input: PromptInput,
): Effect.fn.Return<ConversationPromptRun, NodeRuntimeError> {
  if (instructedCompaction(input.message))
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "command_not_implemented",
        "Codex compacts the whole thread and takes no instructions after /compact; send /compact alone.",
      ),
    );
  const request = yield* startRequest(context, input);
  const turn = startTurn(context, input, request.rpc);
  const turnId = yield* Deferred.await(turn.deferreds.accepted).pipe(
    Effect.onError(() => endTurn(context, turn)),
  );
  if (request.effort !== undefined)
    yield* Ref.set(context.appliedEffort, request.effort);
  const interrupt = interruptTurn(context, turnId);
  return {
    interrupt: Deferred.done(turn.state.stopped, Exit.void).pipe(
      Effect.andThen(interrupt),
    ),
    nativeTurnId: turnId,
    requestId: input.requestId,
    settled: turnSettled(context, turn, interrupt),
    steer: steerTurn(context, turn, turnId),
  };
});

type PreparedLaunch = Omit<
  Parameters<typeof codexSessionLaunch>[0],
  "disabledMcpServers"
>;

/** A short-lived app-server names the MCP servers from its configuration; nothing starts them. */
const discoverMcpServers = (input: OpenInput, launch: PreparedLaunch) =>
  Effect.scoped(
    Effect.gen(function* () {
      const owned = yield* acquireCheckedProcess(
        input,
        codexSessionLaunch({ ...launch, disabledMcpServers: [] }),
      );
      const channel = new CodexSessionChannel(owned.transport);
      yield* handshake(channel, input.dependencies.maiaVersion);
      /*
       * Names from the configuration alone: listing the servers' status
       * starts each one and returns its whole tool catalog, which a large
       * server pushes past any exchange's bound.
       */
      return yield* codexMcpServerNames(
        yield* channel.request({
          budget: codexConfigBudget,
          method: "config/read",
          params: { cwd: codexLaunchDirectory(input.activation) },
        }),
      );
    }),
  );

/**
 * The injected worker Skill's instructions for a coding worker or an
 * orchestrator, under a line naming the Skill since Codex's own Skills list
 * stays off (D-234), its synced Skills, then its Project's, then the
 * repository's `AGENTS.md`, then its Agent's.
 */
const workerInstructions = (
  input: OpenInput,
  repositoryInstructions: string | undefined,
): Pick<CodexWorkerProfile, "instructions"> =>
  codexInstructions([
    workerSkillInjected(input.preparation?.skills ?? [])
      ? CODEX_WORKER_SKILL_INSTRUCTIONS
      : undefined,
    codexSyncedSkillsInstructions(input.preparation?.syncedSkills ?? []),
    input.activation.projectInstructions,
    repositoryInstructions,
    input.activation.executor.instruction,
  ]);

/** The instruction file Codex reads itself in a folder it trusts. */
const CODEX_INSTRUCTION_FILES = ["AGENTS.md"] as const;

/**
 * The repository's `AGENTS.md` files, as Codex reads them: Codex trusts no
 * worker's folder, so it skips them and the Node reads them instead.
 */
const repositoryInstructionsFor = (input: OpenInput) =>
  readRepositoryInstructions(input.dependencies.fileSystem, {
    names: CODEX_INSTRUCTION_FILES,
    root: input.activation.workingDirectory,
    start: codexLaunchDirectory(input.activation),
  }).pipe(Effect.map(Option.getOrUndefined));

/**
 * A coding worker's profile grants its Session's cache folder and, when the
 * preparation allowed it, reading its Project's Git metadata. It asks a
 * person its questions where the Node holds them; a reading worker never asks.
 */
const workerProfile = (
  input: OpenInput,
  executable: string,
  denials: readonly string[],
): CodexWorkerProfile => {
  const platform = input.dependencies.platform ?? process.platform;
  const sandbox = { denials, reads: codexProgramReads(executable, platform) };
  return input.activation.access === "write"
    ? {
        access: "write",
        asks: input.dependencies.approvals !== undefined,
        grants: {
          cacheDirectory: codexSessionCacheDirectory(input.activation),
          gitConfigFile: codexSessionGitConfigFile(input.activation),
          ...(input.preparation?.gitRead === undefined
            ? {}
            : { gitRead: input.preparation.gitRead }),
          platform,
        },
        sandbox,
      }
    : { access: "read", sandbox };
};

const workerFilesFailed = () =>
  makeNodeRuntimeError(
    "storage_failed",
    "The coding Session's Git configuration or cache folder could not be prepared.",
  );

/** A folder the worker wrote stays until a later launch can remove it. */
const removeWorkerWritten = (
  fileSystem: FileSystem.FileSystem,
  directory: string,
) =>
  fileSystem
    .remove(directory, { force: true, recursive: true })
    .pipe(
      Effect.catch(() =>
        Effect.logWarning(
          "maia.node.codex_session_cache_not_removed",
          new Map<string, unknown>([["directory", directory]]),
        ),
      ),
    );

/**
 * A coding worker's files: the Node writes the Git configuration into its
 * own Session folder, which the worker cannot write, and empties the cache
 * folder the worker may write, writing nothing inside it. The cache goes
 * when the runtime's scope ends, after its processes.
 */
const acquireWorkerFiles = (
  fileSystem: FileSystem.FileSystem,
  grants: CodexWriteGrants,
) =>
  Effect.acquireRelease(
    fileSystem
      .writeFileString(grants.gitConfigFile, CODEX_WORKER_GIT_CONFIG, {
        mode: 0o600,
      })
      .pipe(
        Effect.andThen(removeWorkerWritten(fileSystem, grants.cacheDirectory)),
        Effect.andThen(
          fileSystem.makeDirectory(grants.cacheDirectory, {
            mode: 0o700,
            recursive: true,
          }),
        ),
        Effect.mapError(workerFilesFailed),
      ),
    () => removeWorkerWritten(fileSystem, grants.cacheDirectory),
  );

/** A reading worker writes nowhere and runs no Git of its own here. */
const acquireSessionFiles = (
  fileSystem: FileSystem.FileSystem,
  profile: CodexWorkerProfile,
) =>
  profile.access === "write"
    ? acquireWorkerFiles(fileSystem, profile.grants)
    : Effect.void;

/**
 * The read denials and the Node's private state, as named and where they
 * lie, so a link in either path (macOS's `/var`, a linked home folder or
 * auth file) cannot route a read around Codex's `deny` entry. The state
 * folder holds the database, accounts and secret stores, even when the
 * worktree holds it. The Session's own cache folder inside it stays
 * writable. Its Git configuration stays readable on macOS; Codex 0.172's
 * Linux sandbox lifts no read grant under a deny, so there Git finds no
 * global file and reads none, as the profile's masked home leaves it.
 * The profile also denies the shared temporary folder where it lies:
 * Codex names it `/tmp`, which on macOS is a link to `/private/tmp`.
 */
const profileDenials = (input: OpenInput) =>
  denialSpellings([
    ...(input.dependencies.readDenials ?? []),
    input.activation.nodePrivateRoot,
  ]).pipe(
    Effect.flatMap((denials) =>
      temporaryRootLocation().pipe(
        Effect.map((temporary) => [...new Set([...denials, temporary])]),
      ),
    ),
  );

/**
 * The activation with the Node's state folder where it lies, so its denial
 * and every Session folder under it (cache, Git configuration, temporary
 * folder, home) name one real path. The Node refuses a relative one, and
 * one it cannot locate.
 */
const withRealState = (
  input: OpenInput,
): Effect.Effect<OpenInput, NodeRuntimeError> =>
  isAbsolute(input.activation.nodePrivateRoot)
    ? resolvedLocation(input.activation.nodePrivateRoot).pipe(
        Effect.map((nodePrivateRoot) => ({
          ...input,
          activation: { ...input.activation, nodePrivateRoot },
        })),
      )
    : Effect.fail(
        makeNodeRuntimeError(
          "configuration_invalid",
          "The Node's state folder is not an absolute path.",
        ),
      );

/** A sandboxed worker's worktree and start folder, and what each lies outside. */
const workerFoldersOf = (input: OpenInput) => ({
  denials: input.dependencies.readDenials ?? [],
  folders: [
    input.activation.workingDirectory,
    codexLaunchDirectory(input.activation),
  ],
  stateRoot: input.activation.nodePrivateRoot,
});

/**
 * A sandboxed worker's activation with its worktree and start folder
 * where the Node checked them: each an existing folder outside every
 * folder private to the Node, spelled as the operating system stores it,
 * so Codex, its sandbox and the spawn all name the checked folder.
 */
const withCheckedFolders = Effect.fn("CodexSession.checkedFolders")(function* (
  input: OpenInput,
) {
  if (input.activation.hostAuthority !== undefined) return input;
  const named = workerFoldersOf(input).folders;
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
    workerFolders: { checked, named },
  };
});

/**
 * Checks a worker's folders again right before a spawn, after the Node
 * made its per-Session folders: they still lie where they did, outside
 * every private folder.
 */
const requireCheckedFolders = (input: OpenInput) =>
  input.workerFolders === undefined
    ? Effect.void
    : requireFoldersUnchanged(
        workerFoldersOf(input),
        input.workerFolders.checked,
      );

/** Spawns a worker's process once its folders still lie where the Node checked them. */
const acquireCheckedProcess = (
  input: OpenInput,
  request: Parameters<typeof acquireCodexSessionProcess>[1],
) =>
  requireCheckedFolders(input).pipe(
    Effect.andThen(
      acquireCodexSessionProcess(input.dependencies.manager, request),
    ),
  );

/**
 * The folders a worker launch marks untrusted: its worktree and start
 * folder as named and where they lie as the operating system spells them
 * (the letter case and Unicode form Codex's own canonical path has), and
 * each folder above.
 */
const untrustedFoldersFor = (input: OpenInput) =>
  codexUntrustedFolders([
    ...(input.workerFolders?.named ?? []),
    input.activation.workingDirectory,
    codexLaunchDirectory(input.activation),
  ]);

const prepareLaunch = Effect.fn("CodexSession.prepareLaunch")(function* (
  input: OpenInput,
) {
  const { connection, gateway } = yield* requireCodexConnection(input);
  const resolved = yield* input.dependencies.resolveExecutable();
  const denials = yield* profileDenials(input);
  const repositoryInstructions = yield* repositoryInstructionsFor(input);
  const leasedPorts = yield* input.dependencies.leasedPorts?.(
    input.activation.sessionId,
  ) ?? Effect.succeed([]);
  return {
    ...resolved,
    activation: input.activation,
    base: input.dependencies.environment,
    connection,
    ...(gateway === undefined ? {} : { gateway }),
    leasedPorts,
    profile: {
      ...workerProfile(input, resolved.executable, denials),
      ...workerInstructions(input, repositoryInstructions),
    },
    untrustedFolders: untrustedFoldersFor(input),
  };
});

const workerMcpFor = Effect.fn("CodexSession.workerMcp")(function* (
  input: OpenInput,
  credential: undefined | WorkerMcpCredential,
  mcpServers: readonly string[],
) {
  if (mcpServers.includes(WORKER_MCP_SERVER))
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "configuration_invalid",
        "The account already declares Maia's reserved worker MCP server.",
      ),
    );
  return yield* prepareWorkerMcp({
    credential,
    ...(input.dependencies.workerCli === undefined
      ? {}
      : { cli: input.dependencies.workerCli }),
    temporaryDirectory: codexSessionTemporaryDirectory(input.activation),
    worktree: input.activation.workingDirectory,
  });
});

/** The launch's credential file and origin; none when the Node composes no credentials. */
const launchCredential = (input: OpenInput) =>
  input.dependencies.sessionCredential?.(input.activation.sessionId) ??
  Effect.undefined;

/** Maia's worker MCP server for a host Session, when the Node issues credentials. */
const hostWorkerMcp = Effect.fn("CodexSession.hostWorkerMcp")(function* (
  input: OpenInput,
) {
  if (input.dependencies.sessionCredential === undefined) return;
  const credential = yield* launchCredential(input);
  yield* privateDirectory(codexSessionTemporaryDirectory(input.activation));
  return yield* workerMcpFor(input, credential, []);
});

/**
 * A host-authority launch: Maia's worker MCP server reading the Session's
 * own credential file (G1), but no gateway key or MCP discovery; the user's
 * own configuration stays unchanged. The capacity gate admits it first, when
 * the Node supplies one.
 */
const launchHostProcess = Effect.fn("CodexSession.launchHost")(function* (
  input: OpenInput,
) {
  yield* requireCodexConnection(input);
  const workerMcp = yield* hostWorkerMcp(input);
  const owned = yield* acquireCodexSessionProcess(
    input.dependencies.manager,
    codexHostLaunch({
      activation: input.activation,
      base: input.dependencies.environment,
      ...(yield* input.dependencies.resolveExecutable()),
      ...(workerMcp === undefined ? {} : { workerMcp }),
    }),
  );
  return {
    channel: new CodexSessionChannel(
      owned.transport,
      codexAdmittedMcpServers(input.activation, workerMcp !== undefined),
      true,
    ),
    gateway: undefined,
    owned,
  };
});

const launchCodexProcess = Effect.fn("CodexSession.launch")(function* (
  input: OpenInput,
) {
  if (input.activation.hostAuthority !== undefined)
    return yield* launchHostProcess(input);
  const launch = yield* prepareLaunch(input);
  yield* acquireSessionFiles(input.dependencies.fileSystem, launch.profile);
  const mcpServers = yield* discoverMcpServers(input, launch);
  // Discovery starts no thread and gets no credential.
  const workerMcp = yield* workerMcpFor(
    input,
    yield* launchCredential(input),
    mcpServers,
  );
  const owned = yield* acquireCheckedProcess(
    input,
    codexSessionLaunch({
      ...launch,
      disabledMcpServers: mcpServers,
      ...(workerMcp === undefined ? {} : { workerMcp }),
    }),
  );
  return {
    channel: new CodexSessionChannel(
      owned.transport,
      codexAdmittedMcpServers(input.activation, workerMcp !== undefined),
    ),
    gateway: launch.gateway,
    owned,
  };
});

const promptContext = ({
  input: { items, ...input },
  thread,
  ...given
}: Pick<PromptContext, "channel" | "gateway" | "requests" | "stopWorker"> & {
  readonly input: OpenInput;
  readonly thread: OpenThread;
}): PromptContext => {
  const usage = new CodexTurnUsage();
  return {
    ...input,
    ...thread,
    ...given,
    commands: new CodexBackgroundCommands(input.background),
    endedTurns: new Set(),
    files: new CodexFileChanges(),
    ...(items === undefined
      ? {}
      : { items: new CodexItemStream(items, usage), sink: items }),
    stoppedTurns: new Set(),
    usage,
  };
};

/** Ends the worker's process tree, waiting at most the teardown bound; its scope's release reports an unknown cleanup. */
const stopWorkerOf = (
  owned: Effect.Success<ReturnType<typeof launchCodexProcess>>["owned"],
) =>
  owned.process.terminate.pipe(
    Effect.timeoutOption(Duration.millis(STOP_TEARDOWN_MS)),
    Effect.ignore,
  );

/** Request waits live in the conversation's scope, so a stop interrupts them. */
const requestWaits = Effect.fn("CodexSession.requestWaits")(function* () {
  const waits = yield* FiberSet.make();
  const run = yield* FiberSet.runtime(waits)();
  return {
    clear: FiberSet.clear(waits),
    run: (effect: Effect.Effect<void>) => {
      run(effect);
    },
  };
});

const observeProcess = (
  channel: CodexSessionChannel,
  owned: Effect.Success<ReturnType<typeof launchCodexProcess>>["owned"],
) =>
  owned.process.latestSnapshot.pipe(
    Effect.map((snapshot) => ({
      activity: channel.activity(),
      process: conversationProcessUsage(snapshot),
    })),
  );

/** Opens one Codex app-server thread for a durable Maia Session. */
export const openCodexConversation = Effect.fn("CodexSession.open")(function* (
  opened: OpenInput,
): Effect.fn.Return<SessionConversation, NodeRuntimeError, Scope.Scope> {
  const input = yield* withCheckedFolders(yield* withRealState(opened));
  const { activation, dependencies } = input;
  const { channel, gateway, owned } = yield* launchCodexProcess(input);
  const executableVersion = yield* handshake(channel, dependencies.maiaVersion);
  yield* requireCheckedFolders(input);
  const thread = yield* openThread(channel, activation);
  channel.startIdle();
  const context = promptContext({
    channel,
    gateway: gateway !== undefined,
    input,
    requests: yield* requestWaits(),
    stopWorker: stopWorkerOf(owned),
    thread,
  });
  channel.observeIdle(reportBackgroundEnd.bind(undefined, context));
  const { openedModel, threadId } = thread;
  return {
    binding: { runtimeSessionId: threadId, runtimeThreadId: threadId },
    executableVersion,
    failure: Effect.raceFirst(channel.failure(), gateway?.lost ?? Effect.never),
    observe: observeProcess(channel, owned),
    ...(openedModel === undefined ? {} : { openedModel }),
    prompt: (request) => prompt(context, request),
  };
});
