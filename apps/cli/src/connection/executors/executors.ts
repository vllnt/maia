import type { LocalNodeCallResult } from "@maiaos/sdk";
import type * as Crypto from "effect/Crypto";
import * as Effect from "effect/Effect";

import {
  cell,
  fields,
  formatRows,
  type NodeResultPresenter,
  type OutputContext,
  tab,
  writeNodeResult,
} from "../../command-line/emit/index.js";
import {
  type CliArgumentError,
  parseOptions,
  requirePositionals,
} from "../../command-line/input/index.js";
import type { CliNodeCall } from "../../local-node/index.js";
import { describeUsage, redactConnection } from "../output/index.js";

/** What the executors reads ask of the Node; naming it keeps this file out of the command-tree cycle. */
type ExecutorsContext = OutputContext & {
  readonly dependencies: { readonly call?: CliNodeCall };
};
type ExecutorsEffect = Effect.Effect<number, CliArgumentError, Crypto.Crypto>;

type ExecutorsResult =
  | LocalNodeCallResult<"connection.executors.list">
  | LocalNodeCallResult<"connection.executors.show">;
type Entry = LocalNodeCallResult<"connection.executors.show">["executor"];

/** An executor with the accounts it runs on; output never carries account paths. */
const redactEntry = ({ connections, ...entry }: Entry) => ({
  ...entry,
  connections: connections.map(({ connection, ...rest }) => ({
    ...rest,
    connection: redactConnection(connection),
  })),
});
type RedactedEntry = ReturnType<typeof redactEntry>;

const redactResult = (result: ExecutorsResult) =>
  result.method === "connection.executors.list"
    ? { ...result, executors: result.executors.map(redactEntry) }
    : { ...result, executor: redactEntry(result.executor) };
type RedactedResult = ReturnType<typeof redactResult>;

const NO_ACCOUNT = ["-", "-", "-", "-", "-", "-"];

/** One line per account; an executor with none still shows, so a person sees every executor the Node runs. */
const accountLines = ({ connections, executor }: RedactedEntry) =>
  connections.length === 0
    ? [tab([executor, ...NO_ACCOUNT])]
    : connections.map(({ connection, login, models }) =>
        tab([
          executor,
          connection.connectionId,
          cell(connection.name),
          connection.state,
          login,
          cell(
            connection.usage === undefined
              ? "-"
              : describeUsage(connection.usage),
          ),
          models.length === 0 ? "-" : cell(models.join(", ")),
        ]),
      );

const accountTable = (entries: readonly RedactedEntry[]) =>
  formatRows(entries.flatMap(accountLines), (line) => line, {
    empty: "No executors.",
    headers: [
      "EXECUTOR",
      "CONNECTION",
      "NAME",
      "STATE",
      "LOGIN",
      "USAGE",
      "MODELS",
    ],
  });

/** What an executor declares it can do, then its accounts with their sign-in, usage and models. */
const showText = (entry: RedactedEntry) =>
  `${fields([
    ["Executor", entry.executor],
    [
      "Capabilities",
      entry.capabilities.length === 0 ? "none" : entry.capabilities.join(", "),
    ],
  ])}\n${accountTable([entry])}`;

const presenter: NodeResultPresenter<
  ExecutorsResult,
  { readonly command: string; readonly result: RedactedResult }
> = {
  toResult: (value) => ({
    command: value.method,
    result: redactResult(value),
  }),
  toText: ({ result }) =>
    result.method === "connection.executors.list"
      ? accountTable(result.executors)
      : showText(result.executor),
};

const unavailable = () => Effect.die(new Error("Missing the typed Node call."));

/** `maia executors list`: every executor with its accounts, their sign-in state, usage and models. */
export const runExecutorsList = (
  tokens: readonly string[],
  context: ExecutorsContext,
): ExecutorsEffect => {
  requirePositionals(parseOptions(tokens, new Set()).positionals, 0);
  const { call } = context.dependencies;
  if (call === undefined) return unavailable();
  return Effect.map(call("connection.executors.list", {}), (result) =>
    writeNodeResult(result, context, presenter),
  );
};

/** `maia executors show <executor>`: one executor's capabilities and its accounts. */
export const runExecutorsShow = (
  tokens: readonly string[],
  context: ExecutorsContext,
): ExecutorsEffect => {
  const { positionals } = parseOptions(tokens, new Set());
  requirePositionals(positionals, 1);
  const { call } = context.dependencies;
  if (call === undefined) return unavailable();
  return Effect.map(
    call("connection.executors.show", { executor: positionals[0] ?? "" }),
    (result) => writeNodeResult(result, context, presenter),
  );
};
