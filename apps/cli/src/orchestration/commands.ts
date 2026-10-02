import {
  DEFAULT_ORCHESTRATION_TASK_LIST_PAGE_SIZE,
  orchestrationQuestionOpenParametersSchema,
  orchestrationQuestionReplyParametersSchema,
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
  writeDispatchSettleResult,
  writeDispatchShowResult,
  writeInboxAckResult,
  writeInboxCheckResult,
  writeQuestionCancelResult,
  writeQuestionOpenResult,
  writeQuestionReplyResult,
  writeRunCreateResult,
  writeRunListResult,
  writeRunShowResult,
  writeTaskListResult,
  writeTaskShowResult,
} from "../command-line/index.js";

type Parsed = ReturnType<typeof parseOptions>;

const requireOption = (parsed: Parsed, name: string): string => {
  const value = parsed.options.get(name);
  if (value === undefined) {
    throw new CliArgumentError(`Option '${name}' is required.`);
  }
  return value;
};

const coordinatorEpoch = (parsed: Parsed): 1 => {
  if (requireOption(parsed, "--coordinator-epoch") !== "1") {
    throw new CliArgumentError(
      "Option '--coordinator-epoch' must be exactly 1 for local v1.",
    );
  }
  return 1;
};

const revision = (parsed: Parsed, name: string): string =>
  readExpectedRevision(requireOption(parsed, name));

const mutationCommandId = (parsed: Parsed) => {
  const commandId = parsed.options.get("--command-id");
  return commandId === undefined ? {} : { commandId };
};

const questionScope = (parsed: Parsed, runId: string, dispatchId: string) => ({
  coordinatorEpoch: coordinatorEpoch(parsed),
  dispatchId,
  expectedDispatchRevision: revision(parsed, "--expected-dispatch-revision"),
  expectedRunRevision: revision(parsed, "--expected-run-revision"),
  runId,
  ...mutationCommandId(parsed),
});

const parseRunCreateScope = (tokens: readonly string[]) => {
  const parsed = parseOptions(
    tokens,
    new Set(["--command-id"]),
    new Set(["--graph-stdin"]),
  );
  requirePositionals(
    parsed.positionals,
    2,
    "maia run create <workspace-id> <terminal-id> --graph-stdin",
  );
  if (!parsed.flags.has("--graph-stdin")) {
    throw new CliArgumentError("Option '--graph-stdin' is required.");
  }
  const [workspaceId, terminalId] = parsed.positionals;
  if (workspaceId === undefined || terminalId === undefined) {
    throw new CliArgumentError("The Run scope is incomplete.");
  }
  return { parsed, terminalId, workspaceId } as const;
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

const runCreate = (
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

const runShow = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(tokens, new Set());
    requirePositionals(parsed.positionals, 1, "maia run show <run-id>");
    const runId = parsed.positionals[0];
    if (runId === undefined)
      throw new CliArgumentError("The Run ID is missing.");
    const result = yield* context.dependencies.showRun(runId);
    return writeRunShowResult(result, context);
  });

const runList = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(
      tokens,
      new Set(["--after", "--limit", "--workspace"]),
    );
    requirePositionals(parsed.positionals, 0, "maia run list --workspace <id>");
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

const runTaskList = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(tokens, new Set(["--after", "--limit"]));
    requirePositionals(parsed.positionals, 1, "maia run task list <run-id>");
    const runId = parsed.positionals[0];
    if (runId === undefined)
      throw new CliArgumentError("The Run ID is missing.");
    const result = yield* context.dependencies.listTasks({
      afterCursor: readCursor(parsed.options.get("--after")),
      limit: readTaskListPageSize(parsed.options.get("--limit")),
      runId,
    });
    return writeTaskListResult(result, context);
  });

const runTaskShow = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(tokens, new Set());
    requirePositionals(
      parsed.positionals,
      2,
      "maia run task show <run-id> <task-id>",
    );
    const [runId, taskId] = parsed.positionals;
    if (runId === undefined || taskId === undefined) {
      throw new CliArgumentError("The Task show scope is incomplete.");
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

const inboxCheck = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(
      tokens,
      new Set(["--coordinator-epoch", "--limit", "--owner", "--owner-id"]),
    );
    requirePositionals(parsed.positionals, 1, "maia run inbox check <run-id>");
    const runId = parsed.positionals[0];
    if (runId === undefined)
      throw new CliArgumentError("The Run ID is missing.");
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
  "--delivery-id",
  "--expected-mailbox-revision",
  "--owner",
  "--owner-id",
]);

const inboxAck = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(tokens, inboxAckOptions);
    requirePositionals(parsed.positionals, 1, "maia run inbox ack <run-id>");
    const runId = parsed.positionals[0];
    if (runId === undefined)
      throw new CliArgumentError("The Run ID is missing.");
    const result = yield* context.dependencies.acknowledgeRunDelivery({
      coordinatorEpoch: coordinatorEpoch(parsed),
      deliveryId: requireOption(parsed, "--delivery-id"),
      expectedMailboxRevision: revision(parsed, "--expected-mailbox-revision"),
      owner: inboxOwner(parsed, runId),
      runId,
      ...mutationCommandId(parsed),
    });
    return writeInboxAckResult(result, context);
  });

const questionScopeOptions = [
  "--command-id",
  "--coordinator-epoch",
  "--expected-dispatch-revision",
  "--expected-run-revision",
] as const;

const runDispatchIdentifiers = (
  parsed: Parsed,
  usage: string,
  label: "Dispatch" | "Question",
) => {
  requirePositionals(parsed.positionals, 2, usage);
  const [runId, dispatchId] = parsed.positionals;
  if (runId === undefined || dispatchId === undefined) {
    throw new CliArgumentError(`The ${label} scope is incomplete.`);
  }
  return { dispatchId, runId } as const;
};

const questionIdentifiers = (parsed: Parsed, usage: string) => {
  requirePositionals(parsed.positionals, 3, usage);
  const [runId, dispatchId, questionId] = parsed.positionals;
  if (
    runId === undefined ||
    dispatchId === undefined ||
    questionId === undefined
  ) {
    throw new CliArgumentError("The Question scope is incomplete.");
  }
  return { dispatchId, questionId, runId } as const;
};

const parseQuestionOpen = (tokens: readonly string[]) => {
  const parsed = parseOptions(
    tokens,
    new Set([...questionScopeOptions, "--subject"]),
    new Set(["--body-stdin"]),
  );
  const identifiers = runDispatchIdentifiers(
    parsed,
    "maia run question open <run-id> <dispatch-id>",
    "Question",
  );
  if (!parsed.flags.has("--body-stdin")) {
    throw new CliArgumentError("Option '--body-stdin' is required.");
  }
  const input = {
    ...questionScope(parsed, identifiers.runId, identifiers.dispatchId),
    subject: requireOption(parsed, "--subject"),
  } as const;
  if (
    !orchestrationQuestionOpenParametersSchema.safeParse({
      ...input,
      body: "validated-after-metadata",
      commandId: input.commandId ?? "command_metadata_validation",
    }).success
  ) {
    throw new CliArgumentError("The Question-open metadata is invalid.");
  }
  return input;
};

const questionOpen = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const input = parseQuestionOpen(tokens);
    if (context.io.stdin === undefined) {
      throw new CliArgumentError("Standard input is unavailable.");
    }
    const body = yield* context.io.stdin({
      label: "Question body",
      maxBytes: 4 * 1024,
      maxChunks: 256,
    });
    const result = yield* context.dependencies.openRunQuestion({
      ...input,
      body,
    });
    return writeQuestionOpenResult(result, context);
  });

const parseQuestionReply = (tokens: readonly string[]) => {
  const parsed = parseOptions(
    tokens,
    new Set([...questionScopeOptions, "--expected-question-revision"]),
    new Set(["--answer-stdin"]),
  );
  const identifiers = questionIdentifiers(
    parsed,
    "maia run question reply <run-id> <dispatch-id> <question-id>",
  );
  if (!parsed.flags.has("--answer-stdin")) {
    throw new CliArgumentError("Option '--answer-stdin' is required.");
  }
  const input = {
    ...questionScope(parsed, identifiers.runId, identifiers.dispatchId),
    expectedQuestionRevision: revision(parsed, "--expected-question-revision"),
    questionId: identifiers.questionId,
  } as const;
  if (
    !orchestrationQuestionReplyParametersSchema.safeParse({
      ...input,
      answer: "validated-after-metadata",
      commandId: input.commandId ?? "command_metadata_validation",
    }).success
  ) {
    throw new CliArgumentError("The Question-reply metadata is invalid.");
  }
  return input;
};

const questionReply = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const input = parseQuestionReply(tokens);
    if (context.io.stdin === undefined) {
      throw new CliArgumentError("Standard input is unavailable.");
    }
    const answer = yield* context.io.stdin({
      label: "Question answer",
      maxBytes: 4 * 1024,
      maxChunks: 256,
    });
    const result = yield* context.dependencies.replyRunQuestion({
      ...input,
      answer,
    });
    return writeQuestionReplyResult(result, context);
  });

const questionCancel = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(
      tokens,
      new Set([...questionScopeOptions, "--expected-question-revision"]),
    );
    const { dispatchId, questionId, runId } = questionIdentifiers(
      parsed,
      "maia run question cancel <run-id> <dispatch-id> <question-id>",
    );
    const result = yield* context.dependencies.cancelRunQuestion({
      ...questionScope(parsed, runId, dispatchId),
      expectedQuestionRevision: revision(
        parsed,
        "--expected-question-revision",
      ),
      questionId,
    });
    return writeQuestionCancelResult(result, context);
  });

const runDispatchShow = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(tokens, new Set());
    requirePositionals(
      parsed.positionals,
      1,
      "maia run dispatch show <run-id>",
    );
    const runId = parsed.positionals[0];
    if (runId === undefined)
      throw new CliArgumentError("The Run ID is missing.");
    const result = yield* context.dependencies.showDispatch(runId);
    return writeDispatchShowResult(result, context);
  });

const dispatchSettle = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(tokens, new Set(questionScopeOptions));
    const { dispatchId, runId } = runDispatchIdentifiers(
      parsed,
      "maia run dispatch settle-terminal <run-id> <dispatch-id>",
      "Dispatch",
    );
    const result = yield* context.dependencies.settleRunDispatchTerminal(
      questionScope(parsed, runId, dispatchId),
    );
    return writeDispatchSettleResult(result, context);
  });

const runDispatchCommand = (
  nested: string | undefined,
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => {
  if (nested === "show") return runDispatchShow(tokens, context);
  if (nested === "settle-terminal") return dispatchSettle(tokens, context);
  throw new CliArgumentError(
    "Usage: maia run <create|list|show|task list|task show|inbox check|inbox ack|question open|question reply|question cancel|dispatch show|dispatch settle-terminal>",
  );
};

export const runOrchestrationCommand = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => {
  const [subcommand, nested, ...rest] = tokens;
  if (subcommand === "create") return runCreate(tokens.slice(1), context);
  if (subcommand === "list") return runList(tokens.slice(1), context);
  if (subcommand === "show") return runShow(tokens.slice(1), context);
  if (subcommand === "task" && nested === "list")
    return runTaskList(rest, context);
  if (subcommand === "task" && nested === "show")
    return runTaskShow(rest, context);
  if (subcommand === "inbox" && nested === "check")
    return inboxCheck(rest, context);
  if (subcommand === "inbox" && nested === "ack")
    return inboxAck(rest, context);
  if (subcommand === "question" && nested === "open")
    return questionOpen(rest, context);
  if (subcommand === "question" && nested === "reply")
    return questionReply(rest, context);
  if (subcommand === "question" && nested === "cancel")
    return questionCancel(rest, context);
  if (subcommand === "dispatch") {
    return runDispatchCommand(nested, rest, context);
  }
  throw new CliArgumentError(
    "Usage: maia run <create|list|show|task list|task show|inbox check|inbox ack|question open|question reply|question cancel|dispatch show|dispatch settle-terminal>",
  );
};
