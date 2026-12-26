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
} from "@maiaos/protocol";
import { Schema } from "effect";

import { makeNodeRuntimeError } from "../../../../runtime/errors/index.js";
import {
  advanceSignedSqliteInteger,
  commitCommandInCurrentTransaction,
  commitCommandWithMutation,
  type PersistedCommand,
  type PersistedCommandResult,
} from "../../../../storage/journal/index.js";
import {
  FORK_HANDOFF_TURN_LIMIT,
  forkHandoff,
} from "../../../handoff/index.js";
import type { StoredSession } from "../../../storage/projection/index.js";
import {
  SESSION_AGGREGATE_TYPE,
  sessionRuntimeProfile,
} from "../../../storage/record/index.js";
import type { CheckedTurnSendParameters } from "../record/index.js";
import {
  type PreparedTurnAttachment,
  prepareTurnAttachments,
} from "../record/index.js";

import { listCompletedTurns } from "./completed.js";
import {
  advanceSessionRevision,
  type CommitTurnSendContext,
  decodePersistedTurnSend,
  findExistingTurnSend,
  insertQueuedTurn,
  insertTurn,
  interruptedTurnId,
  requirePendingCapacity,
  requireReadySession,
  type SendCheck,
  type SendTurnInput,
} from "./send/index.js";
import { nowDeliveryResultJson } from "./steer.js";

const noAttachments: TurnAttachmentLimits = { maxBytes: 0, mediaTypes: [] };

const newTurnId = (): string => `turn_${randomUUID().replaceAll("-", "")}`;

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
