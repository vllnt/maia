import * as Effect from "effect/Effect";

import {
  type CliArgumentError,
  type CliServices,
  type CommandContext,
  type CommandEffect,
  writeNodeResult,
} from "../command-line/index.js";
import type { CliNodeEffect } from "../local-node/index.js";

import {
  readLedgerCreate,
  readLedgerDispatch,
  readLedgerList,
  readLedgerSettle,
  readLedgerShow,
  readLedgerTasks,
} from "./input.js";
import {
  formatRunLedgerResult,
  type RunLedgerCliResult,
} from "./output/index.js";

const run = <TInput>(
  operation: ((input: TInput) => CliNodeEffect<RunLedgerCliResult>) | undefined,
  input: Effect.Effect<TInput, CliArgumentError, CliServices>,
  context: CommandContext,
): CommandEffect => {
  if (operation === undefined)
    return Effect.die(new Error("Missing Run ledger client."));
  return input.pipe(
    Effect.flatMap(operation),
    Effect.map((result) =>
      writeNodeResult(result, context, {
        toResult: (value) => ({ command: value.method, result: value }),
        toText: formatRunLedgerResult,
      }),
    ),
  );
};

/** `maia run ledger create --workspace <workspace-id> --graph-stdin`. */
export const runLedgerCreate = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  run(
    context.dependencies.createRunLedger,
    readLedgerCreate(tokens, context),
    context,
  );

/** `maia run ledger list --workspace <workspace-id>`. */
export const runLedgerList = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  run(context.dependencies.listRunLedgers, readLedgerList(tokens), context);

/** `maia run ledger task list --run <run-id>`. */
export const runLedgerTaskList = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  run(
    context.dependencies.listRunLedgerTasks,
    readLedgerTasks(tokens),
    context,
  );

/** `maia run ledger task show <task-id> --run <run-id>`. */
export const runLedgerTaskShow = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  run(context.dependencies.showRunLedgerTask, readLedgerShow(tokens), context);

/** `maia run ledger task dispatch <task-id> --run <run-id> --session <session-id>`. */
export const runLedgerTaskDispatch = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  run(
    context.dependencies.dispatchRunLedgerTask,
    readLedgerDispatch(tokens),
    context,
  );

/** `maia run ledger task settle <task-id> --run <run-id> --session <session-id>`. */
export const runLedgerTaskSettle = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  run(
    context.dependencies.settleRunLedgerTask,
    readLedgerSettle(tokens, context),
    context,
  );
