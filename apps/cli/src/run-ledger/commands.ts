import * as Effect from "effect/Effect";

import {
  CliArgumentError,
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
import type { RunLedgerCliResult } from "./output/index.js";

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
      writeNodeResult(result, context, (value) => ({
        command: value.method,
        result: value,
      })),
    ),
  );
};

type LedgerAction = (
  rest: readonly string[],
  context: CommandContext,
) => CommandEffect;

const actions: ReadonlyMap<string, LedgerAction> = new Map<
  string,
  LedgerAction
>([
  [
    "create",
    (rest, context) =>
      run(
        context.dependencies.createRunLedger,
        readLedgerCreate(rest, context),
        context,
      ),
  ],
  [
    "list",
    (rest, context) =>
      run(context.dependencies.listRunLedgers, readLedgerList(rest), context),
  ],
  [
    "task dispatch",
    (rest, context) =>
      run(
        context.dependencies.dispatchRunLedgerTask,
        readLedgerDispatch(rest),
        context,
      ),
  ],
  [
    "task list",
    (rest, context) =>
      run(
        context.dependencies.listRunLedgerTasks,
        readLedgerTasks(rest),
        context,
      ),
  ],
  [
    "task settle",
    (rest, context) =>
      run(
        context.dependencies.settleRunLedgerTask,
        readLedgerSettle(rest, context),
        context,
      ),
  ],
  [
    "task show",
    (rest, context) =>
      run(
        context.dependencies.showRunLedgerTask,
        readLedgerShow(rest),
        context,
      ),
  ],
]);

const USAGE =
  "Usage: maia run ledger create|list|task list|task show|task dispatch|task settle. Use 'maia help run' for options.";

/** `maia run ledger ...`: the Run ledger over executor Sessions. */
export const runLedgerCommand = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => {
  const [first = "", second = "", ...rest] = tokens;
  const nested = first === "task" ? actions.get(`task ${second}`) : undefined;
  if (nested !== undefined) return nested(rest, context);
  const direct = first === "task" ? undefined : actions.get(first);
  if (direct === undefined) throw new CliArgumentError(USAGE);
  return direct(tokens.slice(1), context);
};
