import {
  CliArgumentError,
  parseOptions,
  requirePositionals,
} from "../command-line/arguments.js";
import type { CommandContext } from "../command-line/context.js";
import {
  reportError,
  writeIntegrationApplyResult,
  writeIntegrationPlanResult,
  writeIntegrationRemoveResult,
  writeIntegrationStatusResult,
} from "../command-line/output.js";
import { newCliIdentifier } from "../local-node/client.js";

const INTEGRATION_USAGE =
  "maia integration codex <plan|status|apply <plan-id>|remove> [--command-id <id>]";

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
    commandId:
      parsed.options.get("--command-id") ?? newCliIdentifier("command"),
    positionals: parsed.positionals,
  };
};

const runReads = async (
  action: "plan" | "status",
  rest: readonly string[],
  context: CommandContext,
): Promise<number> => {
  requirePositionals(
    parseOptions(rest, new Set()).positionals,
    0,
    INTEGRATION_USAGE,
  );
  const { planCodexIntegration, statusCodexIntegration } = context.dependencies;
  if (action === "plan")
    return planCodexIntegration === undefined
      ? missingClient(context)
      : writeIntegrationPlanResult(
          await planCodexIntegration({ integration: "codex" }),
          context,
        );
  return statusCodexIntegration === undefined
    ? missingClient(context)
    : writeIntegrationStatusResult(
        await statusCodexIntegration({ integration: "codex" }),
        context,
      );
};

const runMutations = async (
  action: "apply" | "remove",
  rest: readonly string[],
  context: CommandContext,
): Promise<number> => {
  const { applyCodexIntegration, removeCodexIntegration } =
    context.dependencies;
  if (action === "apply") {
    const { commandId, positionals } = readCommandId(rest, 1);
    const planId = positionals[0];
    if (planId === undefined) throw new CliArgumentError(INTEGRATION_USAGE);
    return applyCodexIntegration === undefined
      ? missingClient(context)
      : writeIntegrationApplyResult(
          await applyCodexIntegration({ commandId, planId }),
          context,
        );
  }
  const { commandId } = readCommandId(rest, 0);
  return removeCodexIntegration === undefined
    ? missingClient(context)
    : writeIntegrationRemoveResult(
        await removeCodexIntegration({ commandId, integration: "codex" }),
        context,
      );
};

/** A person approves the exact Codex binary that executor Sessions launch. */
export const runIntegrationCommand = (
  tokens: readonly string[],
  context: CommandContext,
): Promise<number> => {
  const [integration, action, ...rest] = tokens;
  if (integration !== "codex") throw new CliArgumentError(INTEGRATION_USAGE);
  if (action === "plan" || action === "status")
    return runReads(action, rest, context);
  if (action === "apply" || action === "remove")
    return runMutations(action, rest, context);
  throw new CliArgumentError(INTEGRATION_USAGE);
};
