import * as Effect from "effect/Effect";

import {
  CliArgumentError,
  type CommandContext,
  type CommandEffect,
  parseOptions,
  readRevisionOption,
  requirePositionals,
  writeNodeResult,
} from "../command-line/index.js";

const worktreeCommandId = (options: ReadonlyMap<string, string>) => {
  const commandId = options.get("--command-id");
  return commandId === undefined ? {} : { commandId };
};

const readFenceOptions = (options: ReadonlyMap<string, string>) => ({
  expectedFencingEpoch: readRevisionOption(
    options.get("--expected-epoch"),
    "--expected-epoch",
  ),
  expectedPlacementRevision: readRevisionOption(
    options.get("--expected-placement-revision"),
    "--expected-placement-revision",
  ),
  expectedSessionRevision: readRevisionOption(
    options.get("--expected-session-revision"),
    "--expected-session-revision",
  ),
});

const runSessionRelocatePlan = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const usage =
      "maia session relocate plan <session-id> --expected-session-revision <revision> --expected-placement-revision <revision> --expected-epoch <epoch>";
    const parsed = parseOptions(
      tokens,
      new Set([
        "--expected-epoch",
        "--expected-placement-revision",
        "--expected-session-revision",
      ]),
    );
    requirePositionals(parsed.positionals, 1, usage);
    const sessionId = parsed.positionals[0];
    if (sessionId === undefined) throw new CliArgumentError(`Usage: ${usage}`);
    const operation = context.dependencies.planExecutionRelocation;
    if (operation === undefined) throw new Error("Missing relocation client.");
    const result = yield* operation({
      ...readFenceOptions(parsed.options),
      sessionId,
    });
    return writeNodeResult(result, context, (value) => ({
      command: "execution.relocation.plan",
      result: value,
    }));
  });

const APPLY_USAGE =
  "maia session relocate apply <session-id> <plan-id> --plan-digest <digest> --expected-session-revision <revision> --expected-placement-revision <revision> --expected-epoch <epoch> [--command-id <id>]";

const readApplyArguments = (tokens: readonly string[]) => {
  const parsed = parseOptions(
    tokens,
    new Set([
      "--command-id",
      "--expected-epoch",
      "--expected-placement-revision",
      "--expected-session-revision",
      "--plan-digest",
    ]),
  );
  requirePositionals(parsed.positionals, 2, APPLY_USAGE);
  const sessionId = parsed.positionals[0];
  const planId = parsed.positionals[1];
  const planDigest = parsed.options.get("--plan-digest");
  if (
    sessionId === undefined ||
    planId === undefined ||
    planDigest === undefined
  )
    throw new CliArgumentError(`Usage: ${APPLY_USAGE}`);
  return { parsed, planDigest, planId, sessionId };
};

const runSessionRelocateApply = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const { parsed, planDigest, planId, sessionId } =
      readApplyArguments(tokens);
    const operation = context.dependencies.applyExecutionRelocation;
    if (operation === undefined) throw new Error("Missing relocation client.");
    const result = yield* operation({
      ...readFenceOptions(parsed.options),
      planDigest,
      planId,
      sessionId,
      ...worktreeCommandId(parsed.options),
    });
    return writeNodeResult(result, context, (value) => ({
      command: "execution.relocation.apply",
      result: value,
    }));
  });

const runSessionRelocateShow = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(tokens, new Set());
    requirePositionals(
      parsed.positionals,
      1,
      "maia session relocate show <relocation-id>",
    );
    const relocationId = parsed.positionals[0];
    if (relocationId === undefined)
      throw new CliArgumentError(
        "Usage: maia session relocate show <relocation-id>",
      );
    const operation = context.dependencies.showExecutionRelocation;
    if (operation === undefined) throw new Error("Missing relocation client.");
    const result = yield* operation(relocationId);
    return writeNodeResult(result, context, (value) => ({
      command: "execution.relocation.show",
      result: value,
    }));
  });

const runSessionRelocateReconcile = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const usage =
      "maia session relocate reconcile <relocation-id> --expected-operation-revision <revision> [--command-id <id>]";
    const parsed = parseOptions(
      tokens,
      new Set(["--command-id", "--expected-operation-revision"]),
    );
    requirePositionals(parsed.positionals, 1, usage);
    const relocationId = parsed.positionals[0];
    if (relocationId === undefined)
      throw new CliArgumentError(`Usage: ${usage}`);
    const operation = context.dependencies.reconcileExecutionRelocation;
    if (operation === undefined) throw new Error("Missing relocation client.");
    const result = yield* operation({
      expectedOperationRevision: readRevisionOption(
        parsed.options.get("--expected-operation-revision"),
        "--expected-operation-revision",
      ),
      relocationId,
      ...worktreeCommandId(parsed.options),
    });
    return writeNodeResult(result, context, (value) => ({
      command: "execution.relocation.reconcile",
      result: value,
    }));
  });

export const runSessionRelocateCommand = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => {
  const [subcommand, ...rest] = tokens;
  if (subcommand === "apply") return runSessionRelocateApply(rest, context);
  if (subcommand === "plan") return runSessionRelocatePlan(rest, context);
  if (subcommand === "reconcile")
    return runSessionRelocateReconcile(rest, context);
  if (subcommand === "show") return runSessionRelocateShow(rest, context);
  throw new CliArgumentError(
    "Usage: maia session relocate <plan|apply|show|reconcile>",
  );
};
