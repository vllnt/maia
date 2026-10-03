import { MAX_RUN_LEDGER_EVIDENCE_BYTES } from "@maiaos/sdk";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";

import {
  CliArgumentError,
  type CliServices,
  type CommandContext,
  decodeJsonText,
  parseOptions,
  readPageSize,
  readRevisionOption,
  requirePositionals,
} from "../command-line/index.js";
import { commandIdentifier } from "../local-node/index.js";

/** The parsed input with its command ID first: the caller's, or a fresh one. */
const withCommandId = <TInput extends object>(
  options: ReadonlyMap<string, string>,
  input: TInput,
) =>
  Effect.map(commandIdentifier(options.get("--command-id")), (commandId) => ({
    commandId,
    ...input,
  }));

const requireOption = (
  options: ReadonlyMap<string, string>,
  name: string,
): string => {
  const value = options.get(name);
  if (value === undefined)
    throw new CliArgumentError(`Option '${name}' is required.`);
  return value;
};

const readStdin = (
  context: CommandContext,
  label: string,
  maxBytes: number,
): Effect.Effect<string, CliArgumentError, CliServices> => {
  const stdin = context.io.stdin;
  if (stdin === undefined)
    return Effect.fail(new CliArgumentError("Standard input is unavailable."));
  return stdin({ label, maxBytes, maxChunks: 1024 });
};

/** The graph JSON `{ "tasks": [...] }`; the Node checks every Task. */
const readTasks = (context: CommandContext) =>
  Effect.flatMap(readStdin(context, "Run ledger graph", 64 * 1024), (text) =>
    Effect.flatMap(
      decodeJsonText(
        text,
        () =>
          new CliArgumentError("Standard input must be one valid JSON graph."),
      ),
      (graph) =>
        Predicate.hasProperty(graph, "tasks") && Array.isArray(graph.tasks)
          ? Effect.succeed<readonly unknown[]>(graph.tasks)
          : Effect.fail(
              new CliArgumentError(
                'Standard input must be { "tasks": [...] }.',
              ),
            ),
    ),
  );

export const readLedgerCreate = (
  tokens: readonly string[],
  context: CommandContext,
) => {
  const parsed = parseOptions(
    tokens,
    new Set(["--command-id", "--workspace"]),
    new Set(["--graph-stdin"]),
  );
  requirePositionals(parsed.positionals, 0);
  if (!parsed.flags.has("--graph-stdin"))
    throw new CliArgumentError("Option '--graph-stdin' is required.");
  const workspaceId = requireOption(parsed.options, "--workspace");
  return Effect.flatMap(readTasks(context), (tasks) =>
    withCommandId(parsed.options, { tasks, workspaceId }),
  );
};

export const readLedgerList = (tokens: readonly string[]) => {
  const parsed = parseOptions(
    tokens,
    new Set(["--after", "--limit", "--workspace"]),
  );
  requirePositionals(parsed.positionals, 0);
  const afterCursor = parsed.options.get("--after");
  return Effect.succeed({
    limit: readPageSize(parsed.options.get("--limit")),
    workspaceId: requireOption(parsed.options, "--workspace"),
    ...(afterCursor === undefined ? {} : { afterCursor }),
  });
};

export const readLedgerTasks = (tokens: readonly string[]) => {
  const parsed = parseOptions(tokens, new Set(["--run"]), new Set(["--ready"]));
  requirePositionals(parsed.positionals, 0);
  return Effect.succeed({
    runId: requireOption(parsed.options, "--run"),
    ...(parsed.flags.has("--ready") ? { ready: true as const } : {}),
  });
};

export const readLedgerShow = (tokens: readonly string[]) => {
  const parsed = parseOptions(tokens, new Set(["--run"]));
  requirePositionals(parsed.positionals, 1);
  return Effect.succeed({
    runId: requireOption(parsed.options, "--run"),
    taskId: parsed.positionals[0] ?? "",
  });
};

export const readLedgerDispatch = (tokens: readonly string[]) => {
  const parsed = parseOptions(
    tokens,
    new Set([
      "--command-id",
      "--expected-session-revision",
      "--expected-task-revision",
      "--run",
      "--session",
    ]),
  );
  requirePositionals(parsed.positionals, 1);
  return withCommandId(parsed.options, {
    expectedSessionRevision: readRevisionOption(
      parsed.options.get("--expected-session-revision"),
      "--expected-session-revision",
    ),
    expectedTaskRevision: readRevisionOption(
      parsed.options.get("--expected-task-revision"),
      "--expected-task-revision",
    ),
    runId: requireOption(parsed.options, "--run"),
    sessionId: requireOption(parsed.options, "--session"),
    taskId: parsed.positionals[0] ?? "",
  });
};

const readOutcome = (value: string): "failed" | "succeeded" => {
  if (value === "succeeded" || value === "failed") return value;
  throw new CliArgumentError("Option '--outcome' must be succeeded or failed.");
};

const settleFields = (parsed: ReturnType<typeof parseOptions>) => {
  const turnId = parsed.options.get("--turn");
  return {
    expectedTaskRevision: readRevisionOption(
      parsed.options.get("--expected-task-revision"),
      "--expected-task-revision",
    ),
    outcome: readOutcome(requireOption(parsed.options, "--outcome")),
    runId: requireOption(parsed.options, "--run"),
    sessionId: requireOption(parsed.options, "--session"),
    taskId: parsed.positionals[0] ?? "",
    ...(turnId === undefined ? {} : { turnId }),
  };
};

export const readLedgerSettle = (
  tokens: readonly string[],
  context: CommandContext,
) => {
  const parsed = parseOptions(
    tokens,
    new Set([
      "--command-id",
      "--expected-task-revision",
      "--outcome",
      "--run",
      "--session",
      "--turn",
    ]),
    new Set(["--evidence-stdin"]),
  );
  requirePositionals(parsed.positionals, 1);
  if (!parsed.flags.has("--evidence-stdin"))
    throw new CliArgumentError("Option '--evidence-stdin' is required.");
  const fields = settleFields(parsed);
  return Effect.flatMap(
    readStdin(context, "settlement evidence", MAX_RUN_LEDGER_EVIDENCE_BYTES),
    (evidence) => withCommandId(parsed.options, { ...fields, evidence }),
  );
};
