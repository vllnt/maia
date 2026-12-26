import {
  orchestrationQuestionOpenParametersSchema,
  orchestrationQuestionReplyParametersSchema,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import {
  CliArgumentError,
  type CommandContext,
  type CommandEffect,
  parseOptions,
  requirePositionals,
} from "../../command-line/index.js";
import {
  writeDispatchSettleResult,
  writeDispatchShowResult,
  writeQuestionCancelResult,
  writeQuestionOpenResult,
  writeQuestionReplyResult,
} from "../output/index.js";

import {
  coordinatorEpoch,
  mutationCommandId,
  type Parsed,
  requireOption,
  revision,
} from "./core.js";

const questionScope = (parsed: Parsed, runId: string, dispatchId: string) => ({
  coordinatorEpoch: coordinatorEpoch(parsed),
  dispatchId,
  expectedDispatchRevision: revision(parsed, "--expected-dispatch-revision"),
  expectedRunRevision: revision(parsed, "--expected-run-revision"),
  runId,
  ...mutationCommandId(parsed),
});

const questionScopeOptions = [
  "--command-id",
  "--coordinator-epoch",
  "--expected-dispatch-revision",
  "--expected-run-revision",
  "--run",
] as const;

/** `--run` and `--dispatch` name a question's dispatch. */
const runDispatchIdentifiers = (parsed: Parsed) => {
  requirePositionals(parsed.positionals, 0);
  return {
    dispatchId: requireOption(parsed, "--dispatch"),
    runId: requireOption(parsed, "--run"),
  } as const;
};

/** The question acted on, in the dispatch `--run` and `--dispatch` name. */
const questionIdentifiers = (parsed: Parsed) => {
  requirePositionals(parsed.positionals, 1);
  const questionId = parsed.positionals[0];
  if (questionId === undefined)
    throw new CliArgumentError("The Question ID is missing.");
  return {
    dispatchId: requireOption(parsed, "--dispatch"),
    questionId,
    runId: requireOption(parsed, "--run"),
  } as const;
};

const parseQuestionOpen = (tokens: readonly string[]) => {
  const parsed = parseOptions(
    tokens,
    new Set([...questionScopeOptions, "--dispatch", "--subject"]),
    new Set(["--body-stdin"]),
  );
  const identifiers = runDispatchIdentifiers(parsed);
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

/** `maia run question open --run <run-id> --dispatch <dispatch-id>`. */
export const runQuestionOpen = (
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
    new Set([
      ...questionScopeOptions,
      "--dispatch",
      "--expected-question-revision",
    ]),
    new Set(["--answer-stdin"]),
  );
  const identifiers = questionIdentifiers(parsed);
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

/** `maia run question reply <question-id> --run <run-id> --dispatch <dispatch-id>`. */
export const runQuestionReply = (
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

/** `maia run question cancel <question-id> --run <run-id> --dispatch <dispatch-id>`. */
export const runQuestionCancel = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(
      tokens,
      new Set([
        ...questionScopeOptions,
        "--dispatch",
        "--expected-question-revision",
      ]),
    );
    const { dispatchId, questionId, runId } = questionIdentifiers(parsed);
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

/** `maia run dispatch show --run <run-id>`. */
export const runDispatchShow = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(tokens, new Set(["--run"]));
    requirePositionals(parsed.positionals, 0);
    const runId = requireOption(parsed, "--run");
    const result = yield* context.dependencies.showDispatch(runId);
    return writeDispatchShowResult(result, context);
  });

/** `maia run dispatch settle-terminal <dispatch-id> --run <run-id>`. */
export const runDispatchSettleTerminal = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(tokens, new Set(questionScopeOptions));
    requirePositionals(parsed.positionals, 1);
    const runId = requireOption(parsed, "--run");
    const dispatchId = parsed.positionals[0];
    if (dispatchId === undefined)
      throw new CliArgumentError("The Dispatch ID is missing.");
    const result = yield* context.dependencies.settleRunDispatchTerminal(
      questionScope(parsed, runId, dispatchId),
    );
    return writeDispatchSettleResult(result, context);
  });
