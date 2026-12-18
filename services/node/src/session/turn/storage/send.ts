import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import {
  type Session,
  type Turn,
  TURN_SCHEMA_VERSION,
  type TurnAttachmentLimits,
  turnSchema,
  type TurnSendParameters,
  turnSendParametersSchema,
  type TurnSendResult,
  turnSendResultSchema,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { commandReceiptFromPersisted } from "../../../command-receipt/storage/index.js";
import { readStoredConnection } from "../../../connection/index.js";
import { requirePersonWhilePaused } from "../../../goal/index.js";
import {
  makeNodeRuntimeError,
  makeSaturatedError,
  NodeRuntimeError,
} from "../../../runtime/errors/index.js";
import {
  advanceSignedSqliteInteger,
  commitCommandInCurrentTransaction,
  commitCommandWithMutation,
  findPersistedCommand,
  type PersistedCommand,
  type PersistedCommandResult,
} from "../../../storage/journal/index.js";
import { markSessionActivity } from "../../activity/index.js";
import { FORK_HANDOFF_TURN_LIMIT, forkHandoff } from "../../handoff/index.js";
import { sessionRuntimePolicy } from "../../runtime/index.js";
import type { StoredSession } from "../../storage/projection/index.js";
import {
  defaultSessionTitle,
  readSession,
  refuseHeldSwitchFence,
  requireSessionAdmission,
  SESSION_AGGREGATE_TYPE,
  sessionRuntimeProfile,
} from "../../storage/record/index.js";
import {
  consumeUsageLimit,
  dueUsageLimitReset,
} from "../../usage-limit/index.js";

import {
  insertTurnAttachments,
  type PreparedTurnAttachment,
  prepareTurnAttachments,
} from "./attachments.js";
import type { CheckedTurnSendParameters } from "./checked-text.js";
import { listCompletedTurns } from "./completed.js";
import { moveTurnToQueueFront, readRunningTurnId } from "./queue-order.js";
import { nowDeliveryResultJson } from "./steer.js";

type SendTurnInput = {
  readonly actorId: string;
  /** What the Node takes as attachments; a path that passes none takes no file. */
  readonly attachmentLimits?: TurnAttachmentLimits;
  /** With `delivery: "now"`: interrupt the turn found running, where its executor cannot take the text. */
  readonly interruptRunning?: boolean;
  readonly parameters: TurnSendParameters;
  readonly requestDigest: string;
  /**
   * This send resumed or started the Session itself (`session.resume` or
   * `session.start` under its derived command ID): it holds at the revision
   * the Session reached since, within this stop generation.
   */
  readonly resumeStopRevision?: string;
  /** A declared command line, which runs alone: a Session that holds its source's turns keeps them for the next message. */
  readonly runsCommand?: boolean;
  /** The recovery worker sets this to the turn that hit the limit. */
  readonly usageLimitTurnId?: string;
};

/** How a stored send reads back: the bare turn, or the turn beside the path it took. */
const storedNowDelivery = Schema.Struct({
  path: Schema.optional(Schema.Literals(["interrupt-restart", "native"])),
  sourceTurnId: Schema.optional(Schema.String),
  turn: Schema.optional(Schema.Unknown),
});
const decodeStoredNowDelivery = Schema.decodeUnknownSync(storedNowDelivery);

const noAttachments: TurnAttachmentLimits = { maxBytes: 0, mediaTypes: [] };

const countRowSchema = Schema.Struct({ value: Schema.Number });
const decodeCountRow = Schema.decodeUnknownSync(countRowSchema);

const newTurnId = (): string => `turn_${randomUUID().replaceAll("-", "")}`;

/**
 * A Session takes a turn while it runs, and while it starts or recovers: the
 * turn waits in its queue until it runs. A send through a client resumes or
 * starts any other Session first (`resumeForSend`); this refuses the rest.
 */
const SENDABLE_STATES: ReadonlySet<StoredSession["state"]> = new Set([
  "recovering",
  "running",
  "starting",
]);

/** What makes a Session that takes no turn take one, where no send resumed it. */
const notRunningStep = (state: StoredSession["state"]): string => {
  if (state === "idle") return "start it, then send the turn";
  return state === "stopping"
    ? "send the turn again once it stopped"
    : "resume it, then send the turn";
};

/** What a send's checks read: its parameters, and whether the send resumed the Session. */
type SendCheck = Pick<
  SendTurnInput,
  "parameters" | "resumeStopRevision" | "usageLimitTurnId"
>;

const sameStopRevision = (
  database: DatabaseSync,
  sessionId: string,
  stopRevision: string | undefined,
): boolean =>
  stopRevision !== undefined &&
  database
    .prepare(
      `SELECT 1 FROM sessions WHERE session_id = ?
   AND CAST(COALESCE(stop_revision, 0) AS TEXT) = ?`,
    )
    .get(sessionId, stopRevision) !== undefined;

const requireSendableSession = (
  database: DatabaseSync,
  { parameters, resumeStopRevision }: SendCheck,
): StoredSession => {
  const session = readSession(database, parameters.sessionId);
  if (!SENDABLE_STATES.has(session.state)) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      `The session is ${session.state}, not running: ${notRunningStep(session.state)}.`,
      true,
    );
  }
  const resumed = sameStopRevision(database, session.id, resumeStopRevision);
  if (
    (resumeStopRevision !== undefined && !resumed) ||
    (!resumed && session.revision !== parameters.expectedRevision)
  ) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      `The session revision changed before the turn was accepted: it is now ${session.revision}; retry at that revision with the same command id.`,
      true,
    );
  }
  return session;
};

const requireReadyActivation = (
  database: DatabaseSync,
  sessionId: string,
): void => {
  const activation = database
    .prepare(
      `SELECT 1 AS value FROM session_runtime_activations
       WHERE session_id = ? AND status = 'ready'`,
    )
    .get(sessionId);
  if (activation !== undefined) return;
  throw makeNodeRuntimeError(
    "storage_conflict",
    "The session runtime is not ready to accept a turn.",
    true,
  );
};

/**
 * A vendor-limited account would fail the turn at once; refusing it here
 * tells the caller when the account resets instead of queuing a failure.
 */
const requireAvailableAccount = (
  database: DatabaseSync,
  session: StoredSession,
  {
    earlyProbeReset,
    recordedAt,
  }: {
    readonly earlyProbeReset?: string;
    readonly recordedAt: string;
  },
): void => {
  if (session.executor === undefined) return;
  const { limitedUntil } = readStoredConnection(
    database,
    session.executor.connectionId,
  );
  if (
    limitedUntil !== null &&
    limitedUntil > recordedAt &&
    limitedUntil !== earlyProbeReset
  )
    throw makeSaturatedError(
      "account",
      `The Session's account is limited until ${limitedUntil}.`,
    );
};

const requireReadySession = (
  database: DatabaseSync,
  check: SendCheck,
  recordedAt: string,
): StoredSession => {
  const session = requireSendableSession(database, check);
  refuseHeldSwitchFence(database, session.id);
  const earlyProbeReset =
    check.usageLimitTurnId === undefined
      ? undefined
      : dueUsageLimitReset(
          database,
          { sessionId: session.id, turnId: check.usageLimitTurnId },
          recordedAt,
        );
  requireSessionAdmission(database, session);
  if (session.state === "running") requireReadyActivation(database, session.id);
  requireAvailableAccount(database, session, {
    ...(earlyProbeReset === undefined ? {} : { earlyProbeReset }),
    recordedAt,
  });
  return session;
};

/**
 * The checks a send makes of its Session, for a turn a Node stop cut that
 * continues as `actorId`'s own: the Session can take a turn, its runtime is
 * ready, its account is not limited, and a pause a person confirmed admits
 * that person alone. A refusal throws the Node's error, as a send's does.
 */
export const requireContinuableSession = (
  database: DatabaseSync,
  input: {
    readonly actorId: string;
    readonly recordedAt: string;
    readonly sessionId: string;
  },
): void => {
  const session = readSession(database, input.sessionId);
  if (!SENDABLE_STATES.has(session.state)) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      `The session is ${session.state}, not running: ${notRunningStep(session.state)}.`,
      true,
    );
  }
  requireSessionAdmission(database, session);
  if (session.state === "running") requireReadyActivation(database, session.id);
  requireAvailableAccount(database, session, { recordedAt: input.recordedAt });
  requirePersonWhilePaused(database, {
    actorId: input.actorId,
    sessionId: session.id,
  });
};

const requirePendingCapacity = (
  database: DatabaseSync,
  sessionId: string,
  usageLimitTurnId?: string,
): void => {
  const count = decodeCountRow(
    database
      .prepare(
        `SELECT count(*) AS value FROM session_turns
         WHERE session_id = ? AND state IN ('queued', 'dispatching', 'running')`,
      )
      .get(sessionId),
  ).value;
  const reserve =
    usageLimitTurnId === undefined &&
    database
      .prepare(
        "SELECT 1 FROM session_usage_limits WHERE session_id = ? AND retry_at IS NOT NULL",
      )
      .get(sessionId) !== undefined
      ? 1
      : 0;
  const maximum = sessionRuntimePolicy.maximumPendingTurnsPerSession - reserve;
  if (count >= maximum) {
    throw makeNodeRuntimeError(
      "turn_queue_full",
      `The Session already holds ${String(maximum)} pending turns (running plus queued): wait for one to finish, or cancel a queued turn.`,
    );
  }
};

const makeQueuedTurn = ({
  files = [],
  parameters,
  recordedAt,
  session,
}: {
  readonly files?: readonly PreparedTurnAttachment[];
  readonly parameters: TurnSendParameters;
  readonly recordedAt: string;
  readonly session: Session;
}): Turn =>
  turnSchema.parse({
    ...(files.length === 0
      ? {}
      : { attachments: files.map(({ record }) => record) }),
    createdAt: recordedAt,
    id: newTurnId(),
    input: parameters.input,
    revision: "1",
    schemaVersion: TURN_SCHEMA_VERSION,
    sessionId: session.id,
    sessionRevision: advanceSignedSqliteInteger(session.revision).toString(),
    state: "queued",
    updatedAt: recordedAt,
  });

const inputDigest = (turn: Turn): string =>
  createHash("sha256").update(turn.input.text).digest("hex");

const makeSendCommand = (input: {
  readonly command: SendTurnInput;
  readonly interrupts?: string;
  readonly session: StoredSession;
  readonly turn: Turn;
}): PersistedCommand => ({
  actorId: input.command.actorId,
  aggregateId: input.turn.sessionId,
  aggregateType: SESSION_AGGREGATE_TYPE,
  commandId: input.command.parameters.commandId,
  eventPayloadJson: JSON.stringify({
    inputDigest: inputDigest(input.turn),
    ...sessionRuntimeProfile(input.session),
    turnId: input.turn.id,
  }),
  eventType: "turn.queued",
  expectedRevision: BigInt(input.command.parameters.expectedRevision),
  method: "turn.send",
  requestDigest: input.command.requestDigest,
  resultJson: nowDeliveryResultJson(
    input.turn,
    input.interrupts === undefined
      ? undefined
      : { path: "interrupt-restart", sourceTurnId: input.interrupts },
  ),
  targetId: input.turn.id,
  targetType: "turn",
});

const decodeHeld = Schema.decodeUnknownSync(
  Schema.UndefinedOr(
    Schema.Struct({
      createdAt: Schema.String,
      forkOf: Schema.String,
      forkTurn: Schema.NullOr(Schema.String),
    }),
  ),
);

/**
 * A fork or switch that does not rerun a turn starts idle: its first message
 * carries the source's completed turns up to the fork turn, or up to the
 * successor's creation for a switch, then the message itself. A command line
 * before it, whose text starts with `/` and which runs alone, leaves the
 * turns held. Any later message, and a Session that is no successor, goes as
 * sent.
 */
const withHeldHandoff = (
  database: DatabaseSync,
  parameters: TurnSendParameters,
): TurnSendParameters => {
  const held = readHeld(database, parameters.sessionId);
  if (held === undefined) return parameters;
  const turns = listCompletedTurns(database, {
    asOf: held.createdAt,
    limit: FORK_HANDOFF_TURN_LIMIT + 1,
    sessionId: held.forkOf,
    ...(held.forkTurn === null
      ? {}
      : { end: { throughTurnId: held.forkTurn } }),
  });
  const text = forkHandoff(held.forkOf, turns, parameters.input.text);
  return { ...parameters, input: { ...parameters.input, text } };
};

/** A successor that still holds its source's turns: a fork or switch that reruns none, with no turn yet besides command lines. */
const readHeld = (database: DatabaseSync, sessionId: string) =>
  decodeHeld(
    database
      .prepare(
        `SELECT created_at AS createdAt,
           json_extract(labels_json, '$."fork-of"') AS forkOf,
           json_extract(labels_json, '$."fork-turn"') AS forkTurn
         FROM sessions
         WHERE session_id = ?1
           AND json_extract(labels_json, '$."fork-of"') IS NOT NULL
           AND json_extract(labels_json, '$."fork-rerun"') IS NULL
           AND NOT EXISTS (SELECT 1 FROM session_turns
             WHERE session_id = ?1 AND substr(input_text, 1, 1) <> '/')`,
      )
      .get(sessionId),
  );

/** The turn a send queues: its text, after the source's turns when the Session still holds them and the send is no command line. */
const queuedTurn = (
  database: DatabaseSync,
  input: Pick<SendTurnInput, "parameters" | "runsCommand">,
  queued: Omit<Parameters<typeof makeQueuedTurn>[0], "parameters">,
): Turn =>
  makeQueuedTurn({
    ...queued,
    parameters:
      input.runsCommand === true
        ? input.parameters
        : withHeldHandoff(database, input.parameters),
  });

/** An untitled Session takes its title from its first turn; this runs before the turn row exists. */
const titleFromFirstTurn = (database: DatabaseSync, turn: Turn): void => {
  const title = defaultSessionTitle(turn.input.text);
  if (title === undefined) return;
  database
    .prepare(
      `UPDATE sessions SET title = ?1 WHERE session_id = ?2 AND title IS NULL
       AND NOT EXISTS (SELECT 1 FROM session_turns WHERE session_id = ?2)`,
    )
    .run(title, turn.sessionId);
};

/** Every turn's one insert; a pause a person confirmed admits that person's turns alone (D-364). */
const insertTurn = (
  database: DatabaseSync,
  turn: Turn,
  command: { readonly actorId: string; readonly commandId: string },
): void => {
  requirePersonWhilePaused(database, {
    actorId: command.actorId,
    sessionId: turn.sessionId,
  });
  titleFromFirstTurn(database, turn);
  database
    .prepare(
      `INSERT INTO session_turns(
        turn_id, session_id, command_id, state, input_text, revision,
        session_revision, created_at, updated_at
      ) VALUES (?, ?, ?, 'queued', ?, 1, ?, ?, ?)`,
    )
    .run(
      turn.id,
      turn.sessionId,
      command.commandId,
      turn.input.text,
      BigInt(turn.sessionRevision),
      turn.createdAt,
      turn.updatedAt,
    );
  markSessionActivity(database, turn.sessionId, turn.createdAt);
};

const advanceSessionRevision = (
  database: DatabaseSync,
  session: Session,
  turn: Turn,
): void => {
  const result = database
    .prepare(
      `UPDATE sessions SET revision = ?, updated_at = ?
       WHERE session_id = ? AND state IN ('recovering', 'running', 'starting')
         AND revision = ?`,
    )
    .run(
      BigInt(turn.sessionRevision),
      turn.updatedAt,
      session.id,
      BigInt(session.revision),
    );
  if (result.changes !== 1) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The session changed before the turn was accepted.",
      true,
    );
  }
};

const decodePersistedTurnSend = (
  commandId: string,
  result: PersistedCommandResult,
): TurnSendResult => {
  try {
    const stored: unknown = JSON.parse(result.resultJson);
    const { path, sourceTurnId, turn } = decodeStoredNowDelivery(stored);
    return turnSendResultSchema.parse({
      delivery: result.duplicate ? "duplicate" : "new",
      method: "turn.send",
      ...(path === undefined ? {} : { path }),
      receipt: commandReceiptFromPersisted(commandId, result),
      ...(sourceTurnId === undefined ? {} : { sourceTurnId }),
      turn: turnSchema.parse(turn ?? stored),
    });
  } catch (error) {
    if (error instanceof NodeRuntimeError) throw error;
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The persisted turn-send result is invalid.",
    );
  }
};

const findExistingTurnSend = (
  database: DatabaseSync,
  input: SendTurnInput,
): TurnSendResult | undefined => {
  const result = findPersistedCommand(database, {
    actorId: input.actorId,
    commandId: input.parameters.commandId,
    method: "turn.send",
    requestDigest: input.requestDigest,
  });
  return result === undefined
    ? undefined
    : decodePersistedTurnSend(input.parameters.commandId, result);
};

type CommitTurnSendContext = {
  readonly authorize?: (command: PersistedCommand) => void;
  readonly database: DatabaseSync;
  readonly files: readonly PreparedTurnAttachment[];
  readonly input: SendTurnInput;
  readonly recordedAt: string;
  readonly session: StoredSession;
  readonly turn: Turn;
};

/**
 * Rechecks every precondition inside the transaction that inserts the turn.
 * A turn sent with `delivery: "now"` then goes first in the queue.
 */
const insertQueuedTurn = (context: CommitTurnSendContext): void => {
  const sourceTurnId = context.input.usageLimitTurnId;
  requireReadySession(context.database, context.input, context.recordedAt);
  requirePendingCapacity(context.database, context.session.id, sourceTurnId);
  insertTurn(context.database, context.turn, {
    actorId: context.input.actorId,
    commandId: context.input.parameters.commandId,
  });
  insertTurnAttachments(context.database, context.turn, context.files);
  if (sourceTurnId === undefined) {
    context.database
      .prepare(
        "DELETE FROM session_usage_limits WHERE session_id = ? AND retry_at IS NULL",
      )
      .run(context.session.id);
  } else {
    consumeUsageLimit(context.database, {
      now: context.recordedAt,
      sessionId: context.session.id,
      sourceTurnId,
      turnId: context.turn.id,
    });
  }
  advanceSessionRevision(context.database, context.session, context.turn);
  if (context.input.parameters.delivery === "now" || sourceTurnId !== undefined)
    moveTurnToQueueFront(context.database, context.turn.id);
};

/**
 * The running turn a `delivery: "now"` send interrupts, read under the write
 * permit that also commits the send, so no turn starts or ends between the two.
 */
const interruptedTurnId = (
  database: DatabaseSync,
  input: SendTurnInput,
): string | undefined =>
  input.parameters.delivery === "now" && input.interruptRunning === true
    ? readRunningTurnId(database, input.parameters.sessionId)
    : undefined;

const commitTurnSend = (
  context: CommitTurnSendContext,
): PersistedCommandResult => {
  const interrupts = interruptedTurnId(context.database, context.input);
  const command = makeSendCommand({
    command: context.input,
    ...(interrupts === undefined ? {} : { interrupts }),
    session: context.session,
    turn: context.turn,
  });
  return commitCommandWithMutation({
    database: context.database,
    input: command,
    mutate: () => {
      context.authorize?.(command);
      insertQueuedTurn(context);
    },
    recordedAt: context.recordedAt,
  });
};

/** Node-private authorization runs inside the ordinary turn commit transaction.
 * Recovery checks confirmation before returning an existing receipt.
 */
export const sendAuthorizedTurn = (
  database: DatabaseSync,
  rawInput: SendTurnInput,
  authorization: {
    readonly consume: (command: PersistedCommand) => void;
    readonly recordedAt: string;
    readonly recover: () => void;
  },
): TurnSendResult => sendTurnStored(database, rawInput, authorization);

type TurnStorageAuthorization = {
  readonly consume?: (command: PersistedCommand) => void;
  readonly recordedAt: string;
  readonly recover?: () => void;
};

/** The files a send carries, checked against the limits the path passes before any write. */
const prepareSentFiles = (input: SendTurnInput) =>
  prepareTurnAttachments(
    input.attachmentLimits ?? noAttachments,
    input.parameters.attachments,
  );

/** A send that resumed its Session commits at the revision it reads now; its digest still binds the revision the client sent. */
const atSessionRevision = (
  input: SendTurnInput,
  session: StoredSession,
): SendTurnInput =>
  input.resumeStopRevision === undefined
    ? input
    : {
        ...input,
        parameters: { ...input.parameters, expectedRevision: session.revision },
      };

const sendTurnStored = (
  database: DatabaseSync,
  rawInput: SendTurnInput,
  authorization: TurnStorageAuthorization,
): TurnSendResult => {
  const { consume, recordedAt, recover } = authorization;
  const parameters = turnSendParametersSchema.parse(rawInput.parameters);
  const input = { ...rawInput, parameters };
  const existing = findExistingTurnSend(database, input);
  if (existing !== undefined) {
    recover?.();
    return existing;
  }
  const files = prepareSentFiles(input);
  const session = requireReadySession(database, input, recordedAt);
  requirePendingCapacity(database, session.id, input.usageLimitTurnId);
  const turn = queuedTurn(database, input, { files, recordedAt, session });
  const result = commitTurnSend({
    authorize: consume,
    database,
    files,
    input: atSessionRevision(input, session),
    recordedAt,
    session,
    turn,
  });
  if (result.duplicate) recover?.();
  return decodePersistedTurnSend(parameters.commandId, result);
};

/**
 * Raises the refusal `sendTurn` would give before it writes (not sendable,
 * stale revision, hold, runtime not ready, limited account, full queue),
 * and writes nothing. A turn checked here first spends no goal budget when
 * the queue would refuse it.
 */
export const checkTurnSend = (
  database: DatabaseSync,
  check: SendCheck,
  recordedAt: string,
): void => {
  const session = requireReadySession(database, check, recordedAt);
  requirePendingCapacity(database, session.id, check.usageLimitTurnId);
};

export const sendTurn = (
  database: DatabaseSync,
  rawInput: SendTurnInput,
  recordedAt: string,
): TurnSendResult => sendTurnStored(database, rawInput, { recordedAt });

/**
 * Queues a turn inside the caller's open transaction, with its own turn.send
 * receipt and event, so a Run ledger dispatch records the turn and the
 * dispatch atomically. The caller derives the turn's command id, and its
 * text passed the declared-command guard.
 */
export const queueTurnInCurrentTransaction = (
  database: DatabaseSync,
  rawInput: Omit<SendTurnInput, "parameters"> & {
    readonly parameters: CheckedTurnSendParameters;
  },
  recordedAt: string,
): Turn => {
  const parameters = turnSendParametersSchema.parse(rawInput.parameters);
  const input = { ...rawInput, parameters };
  const session = requireReadySession(database, input, recordedAt);
  requirePendingCapacity(database, session.id);
  const turn = queuedTurn(database, input, { recordedAt, session });
  const result = commitCommandInCurrentTransaction(
    database,
    makeSendCommand({ command: input, session, turn }),
    recordedAt,
  );
  if (result.duplicate)
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The derived turn command id was already used.",
    );
  insertTurn(database, turn, {
    actorId: input.actorId,
    commandId: parameters.commandId,
  });
  advanceSessionRevision(database, session, turn);
  return turn;
};

export const turnSendResultFromCommand = (
  commandId: string,
  result: PersistedCommandResult,
): TurnSendResult => decodePersistedTurnSend(commandId, result);
