import type { DatabaseSync } from "node:sqlite";

import { makeNodeRuntimeError } from "../../../../runtime/errors/index.js";

import type {
  PiRpcCommandInput,
  PiRpcReplayMethod,
  PiRpcReplayResult,
} from "./contract.js";
import { requirePiRpcCommandInput } from "./policy.js";

type ReplayRow = {
  readonly method: PiRpcReplayMethod;
  readonly requestDigest: string;
  readonly resultJson: string;
};

const readReplay = (
  database: DatabaseSync,
  commandId: string,
): ReplayRow | undefined =>
  database
    .prepare(
      `SELECT method AS method, request_digest AS requestDigest,
        result_json AS resultJson
       FROM pi_rpc_authorization_command_replays WHERE command_id = ?`,
    )
    .get(commandId) as ReplayRow | undefined;

const parseReplay = <TResult extends Record<string, unknown>>(
  row: ReplayRow,
): PiRpcReplayResult<TResult> => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(row.resultJson);
  } catch {
    parsed = undefined;
  }
  if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed))
    return { ...(parsed as TResult), delivery: "duplicate" };
  throw makeNodeRuntimeError(
    "storage_corrupt",
    "The Pi RPC authorization replay result is invalid.",
  );
};

type ReplayOperation<TResult> =
  | (() => TResult)
  | {
      readonly onNewResult: (result: TResult) => void;
      readonly run: () => TResult;
    };

const requireMatchingReplay = (
  existing: ReplayRow,
  input: PiRpcCommandInput & { readonly method: PiRpcReplayMethod },
): void => {
  if (
    existing.method === input.method &&
    existing.requestDigest === input.requestDigest
  )
    return;
  throw makeNodeRuntimeError(
    "storage_conflict",
    "The Pi RPC command identifier was reused with different input.",
  );
};

const runReplayOperation = <TResult>(
  operation: ReplayOperation<TResult>,
): TResult => {
  const result =
    typeof operation === "function" ? operation() : operation.run();
  if (typeof operation !== "function") operation.onNewResult(result);
  return result;
};

const insertReplay = (
  database: DatabaseSync,
  input: PiRpcCommandInput & { readonly method: PiRpcReplayMethod },
  result: Record<string, unknown>,
): void => {
  database
    .prepare(
      `INSERT INTO pi_rpc_authorization_command_replays(
        command_id, method, request_digest, result_json, created_at
      ) VALUES (?, ?, ?, ?, ?)`,
    )
    .run(
      input.commandId,
      input.method,
      input.requestDigest,
      JSON.stringify(result),
      input.recordedAt,
    );
};

export const withPiRpcReplay = <TResult extends Record<string, unknown>>(
  database: DatabaseSync,
  input: PiRpcCommandInput & { readonly method: PiRpcReplayMethod },
  operation: ReplayOperation<TResult>,
): PiRpcReplayResult<TResult> => {
  requirePiRpcCommandInput(input);
  database.exec("BEGIN IMMEDIATE");
  try {
    const existing = readReplay(database, input.commandId);
    if (existing !== undefined) {
      requireMatchingReplay(existing, input);
      const replay = parseReplay<TResult>(existing);
      database.exec("COMMIT");
      return replay;
    }
    const result = runReplayOperation(operation);
    insertReplay(database, input, result);
    database.exec("COMMIT");
    return { ...result, delivery: "new" };
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
};
