import {
  DEFAULT_RECEIPT_LIST_PAGE_SIZE,
  type ReceiptListParameters,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import {
  CliArgumentError,
  type CommandContext,
  type CommandEffect,
  parseOptions,
  requirePositionals,
  writeNodeResult,
} from "../command-line/index.js";

import { formatReceiptList, projectReceiptListResult } from "./compact-list.js";

const readReceiptListPageSize = (value: string | undefined): number => {
  if (value === undefined) return DEFAULT_RECEIPT_LIST_PAGE_SIZE;
  if (!/^(?:[1-9]|[12]\d|3[0-2])$/u.test(value)) {
    throw new CliArgumentError(
      "Option '--limit' must be an integer from 1 to 32.",
    );
  }
  return Number(value);
};

const optionalListFilter = (
  options: ReadonlyMap<string, string>,
  flag: string,
  key: keyof ReceiptListParameters,
): Partial<ReceiptListParameters> => {
  const value = options.get(flag);
  return value === undefined ? {} : { [key]: value };
};

const readReceiptListParameters = (
  tokens: readonly string[],
): ReceiptListParameters => {
  const parsed = parseOptions(
    tokens,
    new Set([
      "--actor",
      "--after",
      "--limit",
      "--method",
      "--since",
      "--until",
    ]),
  );
  requirePositionals(parsed.positionals, 0);
  return {
    limit: readReceiptListPageSize(parsed.options.get("--limit")),
    ...optionalListFilter(parsed.options, "--actor", "actor"),
    ...optionalListFilter(parsed.options, "--after", "afterCursor"),
    ...optionalListFilter(parsed.options, "--method", "method"),
    ...optionalListFilter(parsed.options, "--since", "since"),
    ...optionalListFilter(parsed.options, "--until", "until"),
  };
};

/** `maia receipt list`. */
export const runReceiptList = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const result = yield* context.dependencies.listReceipts(
      readReceiptListParameters(tokens),
    );
    return writeNodeResult(result, context, {
      toResult: projectReceiptListResult,
      toText: formatReceiptList,
    });
  });

/** `maia receipt show <command-id>`. */
export const runReceiptShow = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(tokens, new Set());
    requirePositionals(parsed.positionals, 1);
    const commandId = parsed.positionals[0];
    if (commandId === undefined) {
      throw new CliArgumentError("The command identifier is missing.");
    }
    const result = yield* context.dependencies.getReceipt(commandId);
    return writeNodeResult(result, context, {
      toResult: (value) => ({
        command: "receipt.show" as const,
        result: value,
      }),
      toText: ({ result: { eventsPruned, receipt } }) =>
        `${receipt.receiptId}\t${receipt.state}\t${receipt.target.type}:${receipt.target.id}${eventsPruned === true ? "\tevents-pruned" : ""}\n`,
    });
  });
