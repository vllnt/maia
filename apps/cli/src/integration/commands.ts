import * as Effect from "effect/Effect";

import {
  CliArgumentError,
  type CommandContext,
  type CommandEffect,
  parseOptions,
  reportError,
  requirePositionals,
  writeIntegrationApplyResult,
  writeIntegrationPlanResult,
  writeIntegrationRemoveResult,
  writeIntegrationStatusResult,
} from "../command-line/index.js";
import { commandIdentifier } from "../local-node/index.js";

const INTEGRATION_USAGE =
  "maia integration <codex|claude-code> <plan|status|apply <plan-id>|remove> [--command-id <id>]";

type Vendor = "claude-code" | "codex";
type Dependencies = CommandContext["dependencies"];

const withInput = <TInput, TResult>(
  operation: ((input: TInput) => TResult) | undefined,
  input: TInput,
): (() => TResult) | undefined =>
  operation === undefined ? undefined : () => operation(input);

const codexOperations = (dependencies: Dependencies, commandId: string) => ({
  apply: dependencies.applyCodexIntegration,
  plan: withInput(dependencies.planCodexIntegration, { integration: "codex" }),
  remove: withInput(dependencies.removeCodexIntegration, {
    commandId,
    integration: "codex",
  }),
  status: withInput(dependencies.statusCodexIntegration, {
    integration: "codex",
  }),
});

const claudeCodeOperations = (
  dependencies: Dependencies,
  commandId: string,
) => ({
  apply: dependencies.applyClaudeCodeIntegration,
  plan: withInput(dependencies.planClaudeCodeIntegration, {
    integration: "claude-code",
  }),
  remove: withInput(dependencies.removeClaudeCodeIntegration, {
    commandId,
    integration: "claude-code",
  }),
  status: withInput(dependencies.statusClaudeCodeIntegration, {
    integration: "claude-code",
  }),
});

/** Each vendor's four operations, so adding a vendor is one entry here. */
const vendorOperations = (
  dependencies: Dependencies,
  vendor: Vendor,
  commandId: string,
) =>
  vendor === "codex"
    ? codexOperations(dependencies, commandId)
    : claudeCodeOperations(dependencies, commandId);

const missingClient = (context: CommandContext): number =>
  reportError(
    {
      code: "internal_error",
      message: "The integration client is unavailable.",
      retryable: false,
    },
    context,
  );

const readCommandId = (tokens: readonly string[], positionals: number) => {
  const parsed = parseOptions(tokens, new Set(["--command-id"]));
  requirePositionals(parsed.positionals, positionals, INTEGRATION_USAGE);
  return {
    commandId: parsed.options.get("--command-id"),
    positionals: parsed.positionals,
  };
};

const runReads = (
  input: { readonly action: "plan" | "status"; readonly vendor: Vendor },
  rest: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    requirePositionals(
      parseOptions(rest, new Set()).positionals,
      0,
      INTEGRATION_USAGE,
    );
    const operations = vendorOperations(context.dependencies, input.vendor, "");
    if (input.action === "plan")
      return operations.plan === undefined
        ? missingClient(context)
        : writeIntegrationPlanResult(yield* operations.plan(), context);
    return operations.status === undefined
      ? missingClient(context)
      : writeIntegrationStatusResult(yield* operations.status(), context);
  });

const runApply = (
  vendor: Vendor,
  rest: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = readCommandId(rest, 1);
    const planId = parsed.positionals[0];
    if (planId === undefined) throw new CliArgumentError(INTEGRATION_USAGE);
    const commandId = yield* commandIdentifier(parsed.commandId);
    const { apply } = vendorOperations(context.dependencies, vendor, commandId);
    return apply === undefined
      ? missingClient(context)
      : writeIntegrationApplyResult(
          yield* apply({ commandId, planId }),
          context,
        );
  });

const runMutations = (
  input: { readonly action: "apply" | "remove"; readonly vendor: Vendor },
  rest: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    if (input.action === "apply")
      return yield* runApply(input.vendor, rest, context);
    const commandId = yield* commandIdentifier(
      readCommandId(rest, 0).commandId,
    );
    const { remove } = vendorOperations(
      context.dependencies,
      input.vendor,
      commandId,
    );
    return remove === undefined
      ? missingClient(context)
      : writeIntegrationRemoveResult(yield* remove(), context);
  });

const isVendor = (value: string | undefined): value is Vendor =>
  value === "codex" || value === "claude-code";

/** A person approves the exact vendor binary that executor Sessions launch. */
export const runIntegrationCommand = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => {
  const [vendor, action, ...rest] = tokens;
  if (!isVendor(vendor)) throw new CliArgumentError(INTEGRATION_USAGE);
  if (action === "plan" || action === "status")
    return runReads({ action, vendor }, rest, context);
  if (action === "apply" || action === "remove")
    return runMutations({ action, vendor }, rest, context);
  throw new CliArgumentError(INTEGRATION_USAGE);
};
