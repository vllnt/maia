import type {
  LocalNodeRequestPayload,
  Session,
  TurnSendParameters,
} from "@maiaos/protocol";
import { EXECUTOR_IDS, parseSessionCommandLine } from "@maiaos/protocol";
import { Effect } from "effect";

import type { ExecutorRegistry } from "../../../../harness/conversation/index.js";
import type { PiManagedRuntimeService } from "../../../../harness/pi-managed/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../../runtime/errors/index.js";
import type { NodeDatabaseResource } from "../../../../storage/database/index.js";
import { denyHostSession } from "../../../host-authority/index.js";
import {
  type CheckedTurnSendParameters,
  checkTurnText,
} from "../../storage/index.js";

export const LOCAL_USER_ACTOR_ID = "actor_local_user";

export type TurnQueueDatabase = Pick<
  NodeDatabaseResource,
  "cancelTurn" | "editTurn" | "promoteTurn" | "readTurnQueue"
>;

export type TurnRequest = Extract<
  LocalNodeRequestPayload,
  {
    readonly method:
      | "turn.attachment.policy"
      | "turn.attachment.read"
      | "turn.cancel"
      | "turn.interrupt"
      | "turn.queue.edit"
      | "turn.queue.list"
      | "turn.queue.promote"
      | "turn.send"
      | "turn.show"
      | "turn.steer.confirm"
      | "turn.steer.preview"
      | "turn.wait";
  }
>;

export type TurnRequestDatabase = Pick<
  NodeDatabaseResource,
  | "acknowledgeTurnInterrupt"
  | "claimPreparedTurnInterrupt"
  | "commit"
  | "fenceTurnInterruptUnknown"
  | "findCommand"
  | "prepareTurnInterrupt"
  | "previewProofs"
  | "readTurnInterrupt"
  | "sendTurn"
  | "settleTurnInterrupt"
  | "showSession"
  | "showTurn"
> &
  Partial<
    Pick<
      NodeDatabaseResource,
      | "approvals"
      | "checkTurnSend"
      | "launches"
      | "readSessionAttachment"
      | "readSessionIdentity"
      | "requirePersonWhilePaused"
      | "spendGoalBudget"
      | "stopSessionByNode"
      | "turnAttachmentLimits"
    >
  > &
  TurnQueueDatabase;

type TurnInterruptRuntime = {
  readonly interruptRunningTurn: (input: {
    readonly runtimeTurnId: string;
    readonly sessionId: string;
  }) => Effect.Effect<{ readonly acknowledged: true }, NodeRuntimeError>;
};

export type TurnRequestServices = {
  readonly database: TurnRequestDatabase;
  readonly executors?: ExecutorRegistry;
  /** Refuses a new turn when the host lacks memory; replays and interrupts never pass it. */
  readonly memoryHeadroom?: Effect.Effect<void, NodeRuntimeError>;
  readonly pi?: Pick<
    PiManagedRuntimeService,
    "interruptRunningTurn" | "wakeSession"
  >;
  /** Brings back a Session a send finds not running; without it the Node refuses such a send. */
  readonly resumeForSend?: ResumeForSend;
};

/**
 * Resumes or starts a Session that does not run before a send queues its
 * turn, once `requireHarness` holds. Returns its stop revision, now or on an
 * earlier try, so a later stop fences the send's wake proof.
 */
export type ResumeForSend = (
  parameters: TurnSendParameters,
  options: {
    readonly actorId: string;
    readonly requireHarness: Effect.Effect<unknown, NodeRuntimeError>;
    readonly usageLimitTurnId?: string;
  },
) => Effect.Effect<string | undefined, NodeRuntimeError>;

export type SelectedTurnRuntime = {
  readonly interruptRunningTurn: TurnInterruptRuntime["interruptRunningTurn"];
  readonly wakeSession: (
    sessionId: string,
  ) => Effect.Effect<void, NodeRuntimeError>;
};

const turnUnavailable = (message: string): NodeRuntimeError =>
  makeNodeRuntimeError("command_not_implemented", message);
const runtimeSelectionUnavailable = () =>
  turnUnavailable("Turn runtime selection is not available from this node.");
const managedPiUnavailable = () =>
  turnUnavailable("Managed Pi turns are not enabled by this node.");

const selectExecutorRuntime = Effect.fn("Turn.selectExecutorRuntime")(
  function* (
    services: TurnRequestServices,
    sessionId: string,
  ): Effect.fn.Return<SelectedTurnRuntime, NodeRuntimeError> {
    const { executor } = (yield* services.database.showSession(sessionId))
      .session;
    if (executor === undefined || services.executors === undefined)
      return yield* Effect.fail(
        turnUnavailable(
          executor === undefined
            ? "Legacy Session turns cannot be mutated by this node."
            : "The Session executor runtime is not enabled by this node.",
        ),
      );
    return yield* services.executors.runtime(executor.kind);
  },
);

export const selectTurnRuntime = Effect.fn("Turn.selectRuntime")(function* (
  services: TurnRequestServices,
  sessionId: string,
): Effect.fn.Return<SelectedTurnRuntime, NodeRuntimeError> {
  const readSessionIdentity = services.database.readSessionIdentity;
  if (readSessionIdentity === undefined)
    return yield* Effect.fail(runtimeSelectionUnavailable());
  const identity = yield* readSessionIdentity(sessionId);
  if (identity.runtime === EXECUTOR_IDS.pi && identity.profile === "pi-rpc") {
    const pi = services.pi;
    if (pi !== undefined) return pi;
    return yield* Effect.fail(managedPiUnavailable());
  }
  return yield* selectExecutorRuntime(services, sessionId);
});

export const requireReadableSession = Effect.fn("Turn.requireReadableSession")(
  function* (
    services: TurnRequestServices,
    sessionId: string,
  ): Effect.fn.Return<void, NodeRuntimeError> {
    const readSessionIdentity = services.database.readSessionIdentity;
    if (readSessionIdentity === undefined) {
      return yield* Effect.fail(runtimeSelectionUnavailable());
    }
    yield* readSessionIdentity(sessionId);
  },
);

/**
 * A Session takes attachments when its executor declares `attachments`; a
 * refusal names the executor, and the Node stores nothing for the turn.
 */
export const requireAttachmentSupport = Effect.fn(
  "Turn.requireAttachmentSupport",
)(function* (
  services: TurnRequestServices,
  sessionId: string,
): Effect.fn.Return<void, NodeRuntimeError> {
  const { executor } = (yield* services.database.showSession(sessionId))
    .session;
  if (executor === undefined || services.executors === undefined)
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "turn_attachment_refused",
        "This node sends attachments to a Session that has an executor.",
      ),
    );
  yield* services.executors
    .require(executor.kind, "attachments")
    .pipe(
      Effect.mapError(({ message }) =>
        makeNodeRuntimeError("turn_attachment_refused", message),
      ),
    );
});

export type Sender = {
  readonly actorId: string;
  readonly interruptRunning: boolean;
  /** The stop revision at which this send woke its Session (`ResumeForSend`). */
  readonly resumeStopRevision?: string;
  /** The text is a declared command line, which runs alone. */
  readonly runsCommand?: boolean;
  /** `false` for a turn that does no work toward the goal: the Node's mirror of a person's goal change. */
  readonly spendsGoalBudget?: false;
  readonly usageLimitTurnId?: string;
};

export const wakeQueuedTurn = Effect.fn("Turn.wakeQueued")(
  (runtime: Pick<SelectedTurnRuntime, "wakeSession">, sessionId: string) =>
    runtime
      .wakeSession(sessionId)
      .pipe(
        Effect.catch((error) =>
          Effect.logWarning(
            "maia.node.turn_wakeup_unavailable",
            new Map<string, unknown>([["code", error.code]]),
          ),
        ),
      ),
);

/** Wakes the runtime that runs a Session's queue, if one does: a queued turn may run now. */
export const wakeSessionQueue = (
  services: TurnRequestServices,
  sessionId: string,
): Effect.Effect<void> =>
  selectTurnRuntime(services, sessionId).pipe(
    Effect.flatMap((runtime) => wakeQueuedTurn(runtime, sessionId)),
    Effect.ignore,
  );

/**
 * Selects the runtime that will run a turn queued outside turn.send, such as
 * a Run ledger dispatch. Call it before queueing, as turn.send does, so a
 * Node without that runtime refuses the work instead of leaving it queued.
 */
export const selectSessionTurnRuntime = Effect.fn("Turn.selectDispatchRuntime")(
  function* (services: TurnRequestServices, sessionId: string) {
    yield* denyHostSession(services.database, sessionId);
    return yield* selectTurnRuntime(services, sessionId);
  },
);

/**
 * The Session's text as turn text, or the declared-command refusal (D-327).
 * A line with a leading slash word reads the Session for its executor; other text does not.
 */
export const checkTurnLine = Effect.fn("Turn.checkText")(function* (
  services: TurnRequestServices,
  text: string,
  session: Effect.Effect<Session, NodeRuntimeError>,
) {
  const kind =
    parseSessionCommandLine(text) === undefined ||
    services.executors === undefined
      ? undefined
      : (yield* session).executor?.kind;
  const checked = checkTurnText(services.executors, kind, text);
  return typeof checked === "string" ? checked : yield* Effect.fail(checked);
});

export type SteerPreviewRequest = Extract<
  TurnRequest,
  { readonly method: "turn.steer.preview" }
>;
export type SteerConfirmRequest = Extract<
  TurnRequest,
  { readonly method: "turn.steer.confirm" }
>;
export type SendRequest = Extract<
  TurnRequest,
  { readonly method: "turn.send" }
>;
/** A `turn.send` whose text passed the declared-command guard. */
export type CheckedSendRequest = Omit<SendRequest, "parameters"> & {
  readonly parameters: CheckedTurnSendParameters;
};
export type InterruptRequest = Extract<
  TurnRequest,
  { readonly method: "turn.interrupt" }
>;
