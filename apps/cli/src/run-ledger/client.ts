import {
  type RunLedgerCreateParameters,
  runLedgerCreateParametersSchema,
  type RunLedgerListParameters,
  runLedgerListParametersSchema,
  type RunLedgerTaskDispatchParameters,
  runLedgerTaskDispatchParametersSchema,
  type RunLedgerTaskListParameters,
  runLedgerTaskListParametersSchema,
  type RunLedgerTaskSettleParameters,
  runLedgerTaskSettleParametersSchema,
  type RunLedgerTaskShowParameters,
  runLedgerTaskShowParametersSchema,
} from "@maiaos/sdk";

import type { CliNodeOperations } from "../local-node/index.js";

/** Ledger changes carry their command id, so an unknown outcome names what to reconcile. */
const mutationClient = (node: CliNodeOperations) => ({
  /** The Node schema checks the graph the caller read from standard input. */
  createRunLedger: (
    input: Omit<RunLedgerCreateParameters, "tasks"> & {
      readonly tasks: readonly unknown[];
    },
  ) =>
    node.runValidatedNodeOperation(
      input,
      runLedgerCreateParametersSchema,
      (client, parameters, options) =>
        client.createRunLedger(parameters, options),
      { commandId: input.commandId },
    ),
  dispatchRunLedgerTask: (input: RunLedgerTaskDispatchParameters) =>
    node.runValidatedNodeOperation(
      input,
      runLedgerTaskDispatchParametersSchema,
      (client, parameters, options) =>
        client.dispatchRunLedgerTask(parameters, options),
      { commandId: input.commandId },
    ),
  settleRunLedgerTask: (input: RunLedgerTaskSettleParameters) =>
    node.runValidatedNodeOperation(
      input,
      runLedgerTaskSettleParametersSchema,
      (client, parameters, options) =>
        client.settleRunLedgerTask(parameters, options),
      { commandId: input.commandId },
    ),
});

// Extends the invocation-owned CliNodeDiscovery Effect layer and SDK boundary.
export const makeRunLedgerClient = (node: CliNodeOperations) => ({
  ...mutationClient(node),
  listRunLedgers: (input: RunLedgerListParameters) =>
    node.runValidatedNodeOperation(
      input,
      runLedgerListParametersSchema,
      (client, parameters, options) =>
        client.listRunLedgers(parameters, options),
    ),
  listRunLedgerTasks: (input: RunLedgerTaskListParameters) =>
    node.runValidatedNodeOperation(
      input,
      runLedgerTaskListParametersSchema,
      (client, parameters, options) =>
        client.listRunLedgerTasks(parameters, options),
    ),
  showRunLedgerTask: (input: RunLedgerTaskShowParameters) =>
    node.runValidatedNodeOperation(
      input,
      runLedgerTaskShowParametersSchema,
      (client, parameters, options) =>
        client.showRunLedgerTask(parameters, options),
    ),
});
export type RunLedgerCliDependencies = ReturnType<typeof makeRunLedgerClient>;
