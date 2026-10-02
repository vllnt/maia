import {
  type RunLedgerCreateParameters,
  runLedgerCreateResultSchema,
  type RunLedgerListParameters,
  runLedgerListResultSchema,
  type RunLedgerTaskDispatchParameters,
  runLedgerTaskDispatchResultSchema,
  type RunLedgerTaskListParameters,
  runLedgerTaskListResultSchema,
  type RunLedgerTaskSettleParameters,
  runLedgerTaskSettleResultSchema,
  type RunLedgerTaskShowParameters,
  runLedgerTaskShowResultSchema,
} from "@maiaos/protocol";

import {
  type EffectClient,
  type LocalNodeEffectRequester,
  verifiedMutation,
} from "../request/effect.js";
import { MaiaClientError } from "../request/index.js";

import type { RunLedgerClient } from "./run-ledger.js";

const requireMatch = (matches: boolean): void => {
  if (!matches)
    throw new MaiaClientError(
      "invalid_response",
      "The Run ledger response did not match the request.",
    );
};

const parseCreate = (value: unknown, input: RunLedgerCreateParameters) => {
  const result = runLedgerCreateResultSchema.parse(value);
  requireMatch(
    result.commandId === input.commandId &&
      result.run.workspaceId === input.workspaceId &&
      result.tasks.map((task) => task.clientKey).join("\n") ===
        input.tasks.map((task) => task.clientKey).join("\n"),
  );
  return result;
};
const parseDispatch = (
  value: unknown,
  input: RunLedgerTaskDispatchParameters,
) => {
  const result = runLedgerTaskDispatchResultSchema.parse(value);
  requireMatch(
    result.commandId === input.commandId &&
      result.task.runId === input.runId &&
      result.task.id === input.taskId &&
      result.dispatch.sessionId === input.sessionId &&
      BigInt(result.task.revision) === BigInt(input.expectedTaskRevision) + 1n,
  );
  return result;
};
const parseSettle = (value: unknown, input: RunLedgerTaskSettleParameters) => {
  const result = runLedgerTaskSettleResultSchema.parse(value);
  const settled = result.task.dispatches.at(-1);
  requireMatch(
    result.commandId === input.commandId &&
      result.task.runId === input.runId &&
      result.task.id === input.taskId &&
      settled?.sessionId === input.sessionId &&
      settled.state === input.outcome &&
      settled.evidence === input.evidence &&
      (input.turnId === undefined || settled.settledTurnId === input.turnId) &&
      BigInt(result.task.revision) === BigInt(input.expectedTaskRevision) + 1n,
  );
  return result;
};
const parseList = (value: unknown, input: RunLedgerListParameters) => {
  const result = runLedgerListResultSchema.parse(value);
  requireMatch(
    result.items.length <= input.limit &&
      result.items.every((run) => run.workspaceId === input.workspaceId) &&
      (result.nextCursor === undefined ||
        result.nextCursor !== input.afterCursor),
  );
  return result;
};
const parseTaskList = (value: unknown, input: RunLedgerTaskListParameters) => {
  const result = runLedgerTaskListResultSchema.parse(value);
  requireMatch(
    result.run.id === input.runId &&
      (input.ready !== true ||
        result.items.every((task) => task.state === "ready")),
  );
  return result;
};
const parseTaskShow = (value: unknown, input: RunLedgerTaskShowParameters) => {
  const result = runLedgerTaskShowResultSchema.parse(value);
  requireMatch(
    result.task.runId === input.runId && result.task.id === input.taskId,
  );
  return result;
};

const makeRunLedgerMutations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): Pick<
  EffectClient<RunLedgerClient, TError>,
  "createRunLedger" | "dispatchRunLedgerTask" | "settleRunLedgerTask"
> => ({
  createRunLedger: (parameters, options) =>
    request(
      { method: "run.ledger.create", parameters },
      { parse: (value) => parseCreate(value, parameters) },
      options,
    ),
  dispatchRunLedgerTask: (parameters, options) =>
    request(
      { method: "run.ledger.task.dispatch", parameters },
      { parse: (value) => parseDispatch(value, parameters) },
      options,
    ),
  settleRunLedgerTask: (parameters, options) =>
    request(
      { method: "run.ledger.task.settle", parameters },
      { parse: (value) => parseSettle(value, parameters) },
      options,
    ),
});

/** The Run ledger: a mutation with an unknown outcome reports `outcome_unknown`. */
export const makeRunLedgerOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): EffectClient<RunLedgerClient, MaiaClientError | TError> => {
  const verified: LocalNodeEffectRequester<MaiaClientError | TError> = (
    payload,
    output,
    options,
  ) => verifiedMutation(request(payload, output, options), options);
  return {
    ...makeRunLedgerMutations(verified),
    listRunLedgers: (parameters, options) =>
      request(
        { method: "run.ledger.list", parameters },
        { parse: (value) => parseList(value, parameters) },
        options,
      ),
    listRunLedgerTasks: (parameters, options) =>
      request(
        { method: "run.ledger.task.list", parameters },
        { parse: (value) => parseTaskList(value, parameters) },
        options,
      ),
    showRunLedgerTask: (parameters, options) =>
      request(
        { method: "run.ledger.task.show", parameters },
        { parse: (value) => parseTaskShow(value, parameters) },
        options,
      ),
  };
};
