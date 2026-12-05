import type {
  InstalledHarnessListResult,
  LocalNodeCallResult,
} from "@maiaos/sdk";
import * as Clock from "effect/Clock";
import type * as SecureRandom from "effect/crypto/SecureRandom";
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
import type {
  CliNodeCall,
  CliNodeEffect,
  CliNodeResult,
} from "../../local-node/index.js";
import { redactConnection } from "../output/index.js";

import { describeReading, usageStateOf } from "./reading.js";

/** What the executors reads ask of the Node; naming it keeps this file out of the command-tree cycle. */
type ExecutorsContext = OutputContext & {
  readonly dependencies: {
    readonly call?: CliNodeCall;
    readonly listInstalledHarnesses?: () => CliNodeEffect<InstalledHarnessListResult>;
  };
};
type ExecutorsEffect = Effect.Effect<
  number,
  CliArgumentError,
  SecureRandom.SecureRandom
>;

type ExecutorsResult =
  | LocalNodeCallResult<"connection.executors.list">
  | LocalNodeCallResult<"connection.executors.show">;
type Entry = LocalNodeCallResult<"connection.executors.show">["executor"];

/**
 * An executor with the accounts it runs on, each with how fresh its usage
 * reading is at `now`; output never carries account paths.
 */
const redactEntry = ({ connections, ...entry }: Entry, now: number) => ({
  ...entry,
  connections: connections.map(({ connection, ...rest }) => ({
    ...rest,
    connection: redactConnection(connection),
    usageState: usageStateOf(connection.usage, now),
  })),
});
type RedactedEntry = ReturnType<typeof redactEntry>;

const redactResult = (result: ExecutorsResult, now: number) =>
  result.method === "connection.executors.list"
    ? {
        ...result,
        executors: result.executors.map((entry) => redactEntry(entry, now)),
      }
    : { ...result, executor: redactEntry(result.executor, now) };
type RedactedResult = ReturnType<typeof redactResult>;

const NO_ACCOUNT = ["-", "-", "-", "-", "-", "-"];

/** One line per account; an executor with none still shows, so a person sees every executor the Node runs. */
const accountLines = ({ connections, executor }: RedactedEntry) =>
  connections.length === 0
    ? [tab([executor, ...NO_ACCOUNT])]
    : connections.map(({ connection, login, models, usageState }) =>
        tab([
          executor,
          connection.connectionId,
          cell(connection.name),
          connection.state,
          login,
          cell(describeReading(connection.usage, usageState)),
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

/** What an executor declares it can do, why it cannot run a Session when it cannot, then its accounts with their sign-in, usage and models. */
const showText = (entry: RedactedEntry) =>
  `${fields([
    ["Executor", entry.executor],
    [
      "Capabilities",
      entry.capabilities.length === 0 ? "none" : entry.capabilities.join(", "),
    ],
    ...(entry.unavailable === undefined
      ? []
      : [["Unavailable", cell(entry.unavailable.reason)] as const]),
  ])}\n${accountTable([entry])}`;

const presenterAt = (
  now: number,
): NodeResultPresenter<
  ExecutorsResult,
  { readonly command: string; readonly result: RedactedResult }
> => ({
  toResult: (value) => ({
    command: value.method,
    result: redactResult(value, now),
  }),
  toText: ({ result }) =>
    result.method === "connection.executors.list"
      ? accountTable(result.executors)
      : showText(result.executor),
});

const unavailable = () => Effect.die(new Error("Missing the typed Node call."));

const REFRESH = "--refresh";

/** A plain read sends no parameter for it; `--refresh` asks the Node to read each vendor now. */
const refreshOf = (flags: ReadonlySet<string>) =>
  flags.has(REFRESH) ? { refresh: true } : {};

/** Dates each reading by this machine's clock as the answer arrives, then prints it. */
const present =
  (context: ExecutorsContext) => (result: CliNodeResult<ExecutorsResult>) =>
    Effect.map(Clock.currentTimeMillis, (now) =>
      writeNodeResult(result, context, presenterAt(now)),
    );

/** `maia executors list [--refresh]`: every executor with its accounts, their sign-in state, usage and models. */
export const runExecutorsList = (
  tokens: readonly string[],
  context: ExecutorsContext,
): ExecutorsEffect => {
  const { flags, positionals } = parseOptions(
    tokens,
    new Set(),
    new Set([REFRESH]),
  );
  requirePositionals(positionals, 0);
  const { call } = context.dependencies;
  if (call === undefined) return unavailable();
  return Effect.flatMap(
    call("connection.executors.list", refreshOf(flags)),
    present(context),
  );
};

/** `maia executors show <executor> [--refresh]`: one executor's capabilities and its accounts. */
export const runExecutorsShow = (
  tokens: readonly string[],
  context: ExecutorsContext,
): ExecutorsEffect => {
  const { flags, positionals } = parseOptions(
    tokens,
    new Set(),
    new Set([REFRESH]),
  );
  requirePositionals(positionals, 1);
  const { call } = context.dependencies;
  if (call === undefined) return unavailable();
  return Effect.flatMap(
    call("connection.executors.show", {
      executor: positionals[0] ?? "",
      ...refreshOf(flags),
    }),
    present(context),
  );
};

/** One row per harness CLI of the Node's catalog; `--json` is the Node's result unchanged. */
const INSTALLED: NodeResultPresenter<
  InstalledHarnessListResult,
  { readonly command: string; readonly result: InstalledHarnessListResult }
> = {
  toResult: (value) => ({ command: value.method, result: value }),
  toText: ({ result }) =>
    formatRows(
      result.items,
      (item) =>
        tab([item.harnessId, item.status, item.detected ? "-" : item.reason]),
      { empty: "", headers: ["HARNESS", "STATUS", "REASON"] },
    ),
};

/** `maia executors detect`: the harness CLIs the Node's machine has, found or not. */
export const runExecutorsDetect = (
  tokens: readonly string[],
  context: ExecutorsContext,
): ExecutorsEffect => {
  requirePositionals(parseOptions(tokens, new Set()).positionals, 0);
  return Effect.map(
    context.dependencies.listInstalledHarnesses?.() ?? unavailable(),
    (result) => writeNodeResult(result, context, INSTALLED),
  );
};
