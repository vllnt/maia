import type { DatabaseSync } from "node:sqlite";

import { makeNodeRuntimeError } from "../../../../errors/index.js";

import type {
  CommandInput,
  IntegrationReplayMethod,
  ReplayResult,
  ReplayRow,
} from "./contract.js";
import { parseJson, requireCommandInput } from "./policy.js";

const replayRow = (
  database: DatabaseSync,
  commandId: string,
): ReplayRow | undefined =>
  database
    .prepare(
      `SELECT
        method AS method,
        request_digest AS requestDigest,
        result_json AS resultJson
       FROM integration_authorization_command_replays
       WHERE command_id = ?`,
    )
    .get(commandId) as ReplayRow | undefined;

const assertReplayMatchesInput = (
  existing: ReplayRow,
  input: CommandInput & { readonly method: IntegrationReplayMethod },
): void => {
  if (
    existing.method === input.method &&
    existing.requestDigest === input.requestDigest
  ) {
    return;
  }
  throw makeNodeRuntimeError(
    "storage_conflict",
    "The command identifier was reused with different integration authorization input.",
  );
};

const persistReplay = (
  database: DatabaseSync,
  input: CommandInput & { readonly method: IntegrationReplayMethod },
  result: unknown,
): void => {
  database
    .prepare(
      `INSERT INTO integration_authorization_command_replays(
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

const replayDuplicate = <TResult extends Record<string, unknown>>(
  existing: ReplayRow,
): ReplayResult<TResult> => {
  const duplicate = parseJson(
    existing.resultJson,
    "The integration authorization replay result",
  ) as TResult;
  return { ...duplicate, delivery: "duplicate" };
};

const runReplayTransaction = <TResult extends Record<string, unknown>>(
  database: DatabaseSync,
  run: () => ReplayResult<TResult>,
): ReplayResult<TResult> => {
  database.exec("BEGIN IMMEDIATE");
  try {
    const result = run();
    database.exec("COMMIT");
    return result;
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
};

export const withReplay = <TResult extends Record<string, unknown>>(
  database: DatabaseSync,
  input: CommandInput & { readonly method: IntegrationReplayMethod },
  operation:
    | (() => TResult)
    | {
        readonly onNewResult: (result: TResult) => void;
        readonly run: () => TResult;
      },
): ReplayResult<TResult> =>
  runReplayTransaction(database, () => {
    requireCommandInput(input);
    const existing = replayRow(database, input.commandId);
    if (existing !== undefined) {
      assertReplayMatchesInput(existing, input);
      return replayDuplicate<TResult>(existing);
    }
    const run = typeof operation === "function" ? operation : operation.run;
    const result = run();
    if (typeof operation !== "function") operation.onNewResult(result);
    persistReplay(database, input, result);
    return { ...result, delivery: "new" };
  });
