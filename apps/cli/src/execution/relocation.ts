import type {
  ExecutionRelocationApplyResult,
  ExecutionRelocationPlanResult,
  ExecutionRelocationReconcileResult,
  ExecutionRelocationShowResult,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import {
  type CommandContext,
  type CommandEffect,
  missingArgument,
  parseOptions,
  readRevisionOption,
  requirePositionals,
  writeNodeResult,
} from "../command-line/index.js";

type CliRelocationResult =
  | {
      readonly command: "execution.relocation.apply";
      readonly result: ExecutionRelocationApplyResult;
    }
  | {
      readonly command: "execution.relocation.plan";
      readonly result: ExecutionRelocationPlanResult;
    }
  | {
      readonly command: "execution.relocation.reconcile";
      readonly result: ExecutionRelocationReconcileResult;
    }
  | {
      readonly command: "execution.relocation.show";
      readonly result: ExecutionRelocationShowResult;
    };

const formatRelocation = (result: CliRelocationResult): string => {
  if (result.command === "execution.relocation.plan")
    return `${result.result.plan.id}\t${String(result.result.plan.eligible)}\t${String(result.result.plan.blockers.length)}\n`;
  if (result.command === "execution.relocation.show")
    return `${result.result.operation.id}\t${result.result.operation.state}\n`;
  return `${result.result.operation.id}\t${result.result.operation.state}\t${result.result.operation.cleanup}\n`;
};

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

/** `maia execution relocation plan <session-id>`. */
export const runRelocationPlan = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(
      tokens,
      new Set([
        "--expected-epoch",
        "--expected-placement-revision",
        "--expected-session-revision",
      ]),
    );
    requirePositionals(parsed.positionals, 1);
    const sessionId = parsed.positionals[0];
    if (sessionId === undefined) throw missingArgument();
    const operation = context.dependencies.planExecutionRelocation;
    if (operation === undefined) throw new Error("Missing relocation client.");
    const result = yield* operation({
      ...readFenceOptions(parsed.options),
      sessionId,
    });
    return writeNodeResult(result, context, {
      toResult: (value): CliRelocationResult => ({
        command: "execution.relocation.plan",
        result: value,
      }),
      toText: formatRelocation,
    });
  });

const readApplyArguments = (tokens: readonly string[]) => {
  const parsed = parseOptions(
    tokens,
    new Set([
      "--command-id",
      "--expected-epoch",
      "--expected-placement-revision",
      "--expected-session-revision",
      "--plan",
      "--plan-digest",
    ]),
  );
  requirePositionals(parsed.positionals, 1);
  const sessionId = parsed.positionals[0];
  const planId = parsed.options.get("--plan");
  const planDigest = parsed.options.get("--plan-digest");
  if (
    sessionId === undefined ||
    planId === undefined ||
    planDigest === undefined
  )
    throw missingArgument();
  return { parsed, planDigest, planId, sessionId };
};

/** `maia execution relocation apply <session-id> --plan <plan-id>`. */
export const runRelocationApply = (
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
    return writeNodeResult(result, context, {
      toResult: (value): CliRelocationResult => ({
        command: "execution.relocation.apply",
        result: value,
      }),
      toText: formatRelocation,
    });
  });

/** `maia execution relocation show <relocation-id>`. */
export const runRelocationShow = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(tokens, new Set());
    requirePositionals(parsed.positionals, 1);
    const relocationId = parsed.positionals[0];
    if (relocationId === undefined) throw missingArgument();
    const operation = context.dependencies.showExecutionRelocation;
    if (operation === undefined) throw new Error("Missing relocation client.");
    const result = yield* operation(relocationId);
    return writeNodeResult(result, context, {
      toResult: (value): CliRelocationResult => ({
        command: "execution.relocation.show",
        result: value,
      }),
      toText: formatRelocation,
    });
  });

/** `maia execution relocation reconcile <relocation-id>`. */
export const runRelocationReconcile = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(
      tokens,
      new Set(["--command-id", "--expected-operation-revision"]),
    );
    requirePositionals(parsed.positionals, 1);
    const relocationId = parsed.positionals[0];
    if (relocationId === undefined) throw missingArgument();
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
    return writeNodeResult(result, context, {
      toResult: (value): CliRelocationResult => ({
        command: "execution.relocation.reconcile",
        result: value,
      }),
      toText: formatRelocation,
    });
  });
