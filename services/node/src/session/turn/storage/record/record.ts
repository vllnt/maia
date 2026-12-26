import type { DatabaseSync, StatementSync } from "node:sqlite";

import {
  connectionModelIdSchema,
  type FailureDetail,
  protocolErrorCodeSchema,
  type Turn,
  TURN_SCHEMA_VERSION,
  turnSchema,
  turnTokenUsageSchema,
} from "@maiaos/protocol";
import { Schema } from "effect";

import {
  makeNodeRuntimeError,
  NodeRuntimeError,
} from "../../../../runtime/errors/index.js";
import { noteUnreadableFailure } from "../../../storage/record/index.js";

const turnRowSchema = Schema.Struct({
  activationCommandId: Schema.NullOr(Schema.String),
  commandId: Schema.String,
  connectionId: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  failureCode: Schema.NullOr(Schema.String),
  failureMessage: Schema.NullOr(Schema.String),
  failureReason: Schema.NullOr(Schema.String),
  harness: Schema.NullOr(Schema.String),
  id: Schema.String,
  inputText: Schema.String,
  model: Schema.NullOr(Schema.String),
  reportedCostUsd: Schema.NullOr(Schema.Number),
  requestedModel: Schema.NullOr(Schema.String),
  responseText: Schema.NullOr(Schema.String),
  /** What the runtime gets instead of the input when the turn continues after a Node stop cut it. */
  resumeText: Schema.NullOr(Schema.String),
  revision: Schema.BigInt,
  runtimeThreadId: Schema.NullOr(Schema.String),
  runtimeTurnId: Schema.NullOr(Schema.String),
  sequence: Schema.BigInt,
  sessionId: Schema.String,
  sessionRevision: Schema.BigInt,
  state: Schema.String,
  tokenUsageJson: Schema.NullOr(Schema.String),
  updatedAt: Schema.String,
});

export type TurnRow = typeof turnRowSchema.Type;

const decodeTurnRowValue = Schema.decodeUnknownSync(turnRowSchema);

export const statementWithBigInts = (
  database: DatabaseSync,
  sql: string,
): StatementSync => {
  const statement = database.prepare(sql);
  statement.setReadBigInts(true);
  return statement;
};

export const turnSelect = `SELECT sequence, turn_id AS id,
  session_id AS sessionId, command_id AS commandId, state, input_text AS inputText,
  runtime_turn_id AS runtimeTurnId, response_text AS responseText,
  token_usage_json AS tokenUsageJson, failure_reason AS failureReason,
  resume_text AS resumeText,
  failure_code AS failureCode, failure_message AS failureMessage,
  harness, connection_id AS connectionId, model,
  requested_model AS requestedModel,
  reported_cost_usd AS reportedCostUsd, runtime_thread_id AS runtimeThreadId,
  activation_command_id AS activationCommandId,
  revision, session_revision AS sessionRevision, created_at AS createdAt,
  updated_at AS updatedAt FROM session_turns`;

export const decodeTurnRow = (row: unknown): TurnRow => decodeTurnRowValue(row);

const parseTokenUsage = (json: null | string) =>
  json === null ? undefined : turnTokenUsageSchema.parse(JSON.parse(json));

const turnBaseFromRow = (row: TurnRow) =>
  ({
    createdAt: row.createdAt,
    id: row.id,
    input: { text: row.inputText, type: "text" },
    revision: row.revision.toString(),
    schemaVersion: TURN_SCHEMA_VERSION,
    sessionId: row.sessionId,
    sessionRevision: row.sessionRevision.toString(),
    updatedAt: row.updatedAt,
  }) as const;

/**
 * A stored model the protocol can carry. A Session model an older Node kept
 * under looser checks reads as none, so the turn itself stays readable.
 */
const readableModel = (model: null | string) =>
  model !== null && connectionModelIdSchema.safeParse(model).success
    ? { model }
    : {};

const completedTurnFromRow = (row: TurnRow): Turn =>
  turnSchema.parse({
    ...turnBaseFromRow(row),
    ...(row.harness === null ? {} : { harness: row.harness }),
    ...readableModel(row.model),
    ...(row.reportedCostUsd === null
      ? {}
      : { reportedCostUsd: row.reportedCostUsd }),
    responseText: row.responseText,
    state: row.state,
    ...(row.tokenUsageJson === null
      ? {}
      : { tokenUsage: parseTokenUsage(row.tokenUsageJson) }),
  });

/** Notes a turn whose stored failure the protocol cannot carry. */
type UnreadableFailureSink = (turnId: string) => void;

/**
 * A stored failure the protocol cannot carry, such as one an older or newer
 * Node wrote, reads as no failure so the turn itself stays readable. Maia
 * stores a code and a message together, so one without the other is no failure.
 */
const failureProjection = (
  row: TurnRow,
  onUnreadable?: UnreadableFailureSink,
): { readonly failure?: FailureDetail } => {
  if (row.failureCode === null && row.failureMessage === null) return {};
  if (
    row.failureCode !== null &&
    row.failureMessage !== null &&
    protocolErrorCodeSchema.safeParse(row.failureCode).success
  )
    return { failure: { code: row.failureCode, message: row.failureMessage } };
  onUnreadable?.(row.id);
  return {};
};

export const turnFromRow = (
  row: TurnRow,
  onUnreadable?: UnreadableFailureSink,
): Turn => {
  switch (row.state) {
    case "completed":
      return completedTurnFromRow(row);
    case "failed":
    case "outcome-unknown":
      return turnSchema.parse({
        ...turnBaseFromRow(row),
        ...failureProjection(row, onUnreadable),
        failureReason: row.failureReason,
        state: row.state,
      });
    default:
      return turnSchema.parse({ ...turnBaseFromRow(row), state: row.state });
  }
};

export const readTurnRow = (
  database: DatabaseSync,
  turnId: string,
): TurnRow => {
  const row = statementWithBigInts(
    database,
    `${turnSelect} WHERE turn_id = ?`,
  ).get(turnId);
  if (row === undefined) {
    throw makeNodeRuntimeError("resource_not_found", "The turn was not found.");
  }
  return decodeTurnRow(row);
};

export const readTurn = (database: DatabaseSync, turnId: string): Turn => {
  try {
    return turnFromRow(readTurnRow(database, turnId), (id) => {
      noteUnreadableFailure(database, { id, kind: "turn" });
    });
  } catch (error) {
    if (error instanceof NodeRuntimeError) throw error;
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The persisted turn is invalid.",
    );
  }
};
