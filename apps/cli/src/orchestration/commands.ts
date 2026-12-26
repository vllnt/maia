import {
  DEFAULT_ORCHESTRATION_TASK_LIST_PAGE_SIZE,
  orchestrationTaskGraphSchema,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import {
  CliArgumentError,
  type CommandContext,
  type CommandEffect,
  decodeJsonText,
  parseOptions,
  readCursor,
  readExpectedRevision,
  readPageSize,
  requirePositionals,
} from "../command-line/index.js";

import {
  writeInboxAckResult,
  writeInboxCheckResult,
  writeRunCreateResult,
  writeRunListResult,
  writeRunShowResult,
  writeTaskListResult,
  writeTaskShowResult,
} from "./output/index.js";

export type Parsed = ReturnType<typeof parseOptions>;

export const requireOption = (parsed: Parsed, name: string): string => {
  const value = parsed.options.get(name);
  if (value === undefined) {
    throw new CliArgumentError(`Option '${name}' is required.`);
  }
  return value;
};

export const coordinatorEpoch = (parsed: Parsed): 1 => {
  if (requireOption(parsed, "--coordinator-epoch") !== "1") {
    throw new CliArgumentError(
      "Option '--coordinator-epoch' must be exactly 1 for local v1.",
    );
  }
  return 1;
};

export const revision = (parsed: Parsed, name: string): string =>
  readExpectedRevision(requireOption(parsed, name));

export const mutationCommandId = (parsed: Parsed) => {
  const commandId = parsed.options.get("--command-id");
  return commandId === undefined ? {} : { commandId };
};

const parseRunCreateScope = (tokens: readonly string[]) => {
  const parsed = parseOptions(
    tokens,
    new Set(["--command-id", "--terminal", "--workspace"]),
    new Set(["--graph-stdin"]),
  );
  requirePositionals(parsed.positionals, 0);
  if (!parsed.flags.has("--graph-stdin")) {
    throw new CliArgumentError("Option '--graph-stdin' is required.");
  }
  return {
    parsed,
    terminalId: requireOption(parsed, "--terminal"),
    workspaceId: requireOption(parsed, "--workspace"),
  } as const;
};

const readTaskGraph = (context: CommandContext) => {
  const stdin = context.io.stdin;
  if (stdin === undefined) {
    throw new CliArgumentError("Standard input is unavailable.");
  }
  return stdin({
    label: "orchestration graph",
    maxBytes: 64 * 1024,
    maxChunks: 1024,
  }).pipe(
    Effect.flatMap((graphText) =>
      decodeJsonText(
        graphText,
        () =>
          new CliArgumentError("Standard input must be one valid JSON graph."),
      ),
    ),
    Effect.flatMap((rawGraph) => {
      const graph = orchestrationTaskGraphSchema.safeParse(rawGraph);
      return graph.success
        ? Effect.succeed(graph.data)
        : Effect.fail(
            new CliArgumentError("Standard input is not a valid Task graph."),
          );
    }),
  );
};

/** `maia run create --workspace <workspace-id> --terminal <terminal-id> --graph-stdin`. */
export const runCreate = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const { parsed, terminalId, workspaceId } = parseRunCreateScope(tokens);
    const graph = yield* readTaskGraph(context);
    const result = yield* context.dependencies.createRun({
      graph,
      terminalId,
      workspaceId,
      ...mutationCommandId(parsed),
    });
    return writeRunCreateResult(result, context);
  });

/** `maia run show <run-id>`. */
export const runShow = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(tokens, new Set());
    requirePositionals(parsed.positionals, 1);
    const runId = parsed.positionals[0];
    if (runId === undefined)
      throw new CliArgumentError("The Run ID is missing.");
    const result = yield* context.dependencies.showRun(runId);
    return writeRunShowResult(result, context);
  });

/** `maia run list --workspace <workspace-id>`. */
export const runList = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(
      tokens,
      new Set(["--after", "--limit", "--workspace"]),
    );
    requirePositionals(parsed.positionals, 0);
    const workspaceId = parsed.options.get("--workspace");
    if (workspaceId === undefined) {
      throw new CliArgumentError("Option '--workspace' is required.");
    }
    const result = yield* context.dependencies.listRuns({
      afterCursor: readCursor(parsed.options.get("--after")),
      limit: readPageSize(parsed.options.get("--limit")),
      workspaceId,
    });
    return writeRunListResult(result, context, workspaceId);
  });

const readTaskListPageSize = (value: string | undefined): number => {
  if (value === undefined) return DEFAULT_ORCHESTRATION_TASK_LIST_PAGE_SIZE;
  if (!/^(?:[1-9]|[12]\d|3[0-2])$/u.test(value)) {
    throw new CliArgumentError(
      "Option '--limit' must be an integer from 1 to 32.",
    );
  }
  return Number(value);
};

/** `maia run task list --run <run-id>`. */
export const runTaskList = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(
      tokens,
      new Set(["--after", "--limit", "--run"]),
    );
    requirePositionals(parsed.positionals, 0);
    const runId = requireOption(parsed, "--run");
    const result = yield* context.dependencies.listTasks({
      afterCursor: readCursor(parsed.options.get("--after")),
      limit: readTaskListPageSize(parsed.options.get("--limit")),
      runId,
    });
    return writeTaskListResult(result, context);
  });

/** `maia run task show <task-id> --run <run-id>`. */
export const runTaskShow = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(tokens, new Set(["--run"]));
    requirePositionals(parsed.positionals, 1);
    const runId = requireOption(parsed, "--run");
    const taskId = parsed.positionals[0];
    if (taskId === undefined) {
      throw new CliArgumentError("The Task ID is missing.");
    }
    const result = yield* context.dependencies.showTask({ runId, taskId });
    return writeTaskShowResult(result, context);
  });

const inboxOwner = (parsed: Parsed, runId: string) => {
  const kind = requireOption(parsed, "--owner");
  if (kind !== "run" && kind !== "dispatch") {
    throw new CliArgumentError("Option '--owner' must be run or dispatch.");
  }
  const id = requireOption(parsed, "--owner-id");
  if (kind === "run" && id !== runId) {
    throw new CliArgumentError("A Run inbox owner ID must equal the Run ID.");
  }
  return { id, kind } as const;
};

/** `maia run inbox check --run <run-id>`. */
export const runInboxCheck = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(
      tokens,
      new Set([
        "--coordinator-epoch",
        "--limit",
        "--owner",
        "--owner-id",
        "--run",
      ]),
    );
    requirePositionals(parsed.positionals, 0);
    const runId = requireOption(parsed, "--run");
    const limitValue = parsed.options.get("--limit") ?? "8";
    if (!/^(?:[1-9]|1[0-6])$/u.test(limitValue)) {
      throw new CliArgumentError("Option '--limit' must be from 1 to 16.");
    }
    const result = yield* context.dependencies.checkRunInbox({
      coordinatorEpoch: coordinatorEpoch(parsed),
      limit: Number(limitValue),
      owner: inboxOwner(parsed, runId),
      runId,
    });
    return writeInboxCheckResult(result, context);
  });

const inboxAckOptions = new Set([
  "--command-id",
  "--coordinator-epoch",
  "--expected-mailbox-revision",
  "--owner",
  "--owner-id",
  "--run",
]);

/** `maia run inbox ack <delivery-id> --run <run-id>`. */
export const runInboxAck = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(tokens, inboxAckOptions);
    requirePositionals(parsed.positionals, 1);
    const runId = requireOption(parsed, "--run");
    const deliveryId = parsed.positionals[0];
    if (deliveryId === undefined)
      throw new CliArgumentError("The delivery ID is missing.");
    const result = yield* context.dependencies.acknowledgeRunDelivery({
      coordinatorEpoch: coordinatorEpoch(parsed),
      deliveryId,
      expectedMailboxRevision: revision(parsed, "--expected-mailbox-revision"),
      owner: inboxOwner(parsed, runId),
      runId,
      ...mutationCommandId(parsed),
    });
    return writeInboxAckResult(result, context);
  });
