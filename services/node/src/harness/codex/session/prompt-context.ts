import { Effect } from "effect";

import {
  makeProviderUsageLimitError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";
import {
  type ConversationWakeSink,
  declineFeedbackMessage,
  type ExecutorSessionActivationInput,
  type TurnSignalSink,
  type WorkerApprovalOutcome,
} from "../../conversation/index.js";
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
import type {
  CodexRpcRecord,
  CodexServerRequest,
  CodexSessionChannel,
} from "../session-channel/index.js";
import {
  codexLimitResetAt,
  codexNotificationTurnId,
  codexSignal,
  codexTurnInput,
} from "../session-protocol/index.js";

import type {
  CodexExecutorDependencies,
  OpenInput,
  OpenThread,
} from "./open-thread.js";
import {
  held,
  type HeldRequest,
  type TurnState,
  whileHeld,
} from "./turn-state.js";

export type PromptContext = OpenThread & {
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
export const reportBackgroundEnd = (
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

export const enrichUsageLimit = (
  context: PromptContext,
  error: NodeRuntimeError,
) => {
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
export const reportingSignals =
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
export const observedBy =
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
export const holdRequest =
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

/** The `turn/steer` request that names the running turn Codex must still hold. */
export const steerRequest = (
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

export const promptContext = ({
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
