import { EXECUTOR_IDS } from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import {
  CliArgumentError,
  type CommandContext,
  type CommandEffect,
  type NodeResultPresenter,
  parseOptions,
  reportError,
  requirePositionals,
  writeNodeResult,
} from "../command-line/index.js";
import { commandIdentifier } from "../local-node/index.js";

import {
  type CliIntegrationApply,
  type CliIntegrationPlan,
  type CliIntegrationRemove,
  type CliIntegrationStatus,
  formatIntegrationApply,
  formatIntegrationPlan,
  formatIntegrationRemove,
  formatIntegrationStatus,
} from "./output.js";

const CLAUDE_CODE = EXECUTOR_IDS.claudeCode;
const MAIA_AGENT = EXECUTOR_IDS.maiaAgent;
const PI = EXECUTOR_IDS.pi;
const ANTIGRAVITY = EXECUTOR_IDS.antigravity;
const GROK_CLI = EXECUTOR_IDS.grokCli;
type Vendor =
  | "codex"
  | typeof ANTIGRAVITY
  | typeof CLAUDE_CODE
  | typeof GROK_CLI
  | typeof MAIA_AGENT
  | typeof PI;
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
    integration: CLAUDE_CODE,
  }),
  remove: withInput(dependencies.removeClaudeCodeIntegration, {
    commandId,
    integration: CLAUDE_CODE,
  }),
  status: withInput(dependencies.statusClaudeCodeIntegration, {
    integration: CLAUDE_CODE,
  }),
});

const maiaAgentOperations = (
  dependencies: Dependencies,
  commandId: string,
) => ({
  apply: dependencies.applyMaiaAgentIntegration,
  plan: withInput(dependencies.planMaiaAgentIntegration, {
    integration: MAIA_AGENT,
  }),
  remove: withInput(dependencies.removeMaiaAgentIntegration, {
    commandId,
    integration: MAIA_AGENT,
  }),
  status: withInput(dependencies.statusMaiaAgentIntegration, {
    integration: MAIA_AGENT,
  }),
});

const antigravityOperations = (
  dependencies: Dependencies,
  commandId: string,
) => ({
  apply: dependencies.applyAntigravityIntegration,
  plan: withInput(dependencies.planAntigravityIntegration, {
    integration: ANTIGRAVITY,
  }),
  remove: withInput(dependencies.removeAntigravityIntegration, {
    commandId,
    integration: ANTIGRAVITY,
  }),
  status: withInput(dependencies.statusAntigravityIntegration, {
    integration: ANTIGRAVITY,
  }),
});

const grokCliOperations = (dependencies: Dependencies, commandId: string) => ({
  apply: dependencies.applyGrokCliIntegration,
  plan: withInput(dependencies.planGrokCliIntegration, {
    integration: GROK_CLI,
  }),
  remove: withInput(dependencies.removeGrokCliIntegration, {
    commandId,
    integration: GROK_CLI,
  }),
  status: withInput(dependencies.statusGrokCliIntegration, {
    integration: GROK_CLI,
  }),
});

const piOperations = (dependencies: Dependencies, commandId: string) => ({
  apply: dependencies.applyPiIntegration,
  plan: withInput(dependencies.planPiIntegration, { integration: PI }),
  remove: withInput(dependencies.removePiIntegration, {
    commandId,
    integration: PI,
  }),
  status: withInput(dependencies.statusPiIntegration, { integration: PI }),
});

/** Each vendor's four operations, so adding a vendor is one entry here. */
const vendorOperations = (
  dependencies: Dependencies,
  vendor: Vendor,
  commandId: string,
) => {
  switch (vendor) {
    case "codex":
      return codexOperations(dependencies, commandId);
    case CLAUDE_CODE:
      return claudeCodeOperations(dependencies, commandId);
    case MAIA_AGENT:
      return maiaAgentOperations(dependencies, commandId);
    case PI:
      return piOperations(dependencies, commandId);
    case ANTIGRAVITY:
      return antigravityOperations(dependencies, commandId);
    case GROK_CLI:
      return grokCliOperations(dependencies, commandId);
  }
};

const missingClient = (context: CommandContext): number =>
  reportError(
    {
      code: "internal_error",
      message: "The integration client is unavailable.",
      retryable: false,
    },
    context,
  );

const readCommandId = (
  tokens: readonly string[],
  options: readonly string[] = [],
) => {
  const parsed = parseOptions(tokens, new Set(["--command-id", ...options]));
  requirePositionals(parsed.positionals, 0);
  return {
    commandId: parsed.options.get("--command-id"),
    options: parsed.options,
  };
};

const APPLY_PRESENTER: NodeResultPresenter<
  CliIntegrationApply["result"],
  CliIntegrationApply
> = {
  toResult: (result) => ({ command: "integration.apply", result }),
  toText: formatIntegrationApply,
};

const PLAN_PRESENTER: NodeResultPresenter<
  CliIntegrationPlan["result"],
  CliIntegrationPlan
> = {
  toResult: (result) => ({ command: "integration.plan", result }),
  toText: formatIntegrationPlan,
};

const REMOVE_PRESENTER: NodeResultPresenter<
  CliIntegrationRemove["result"],
  CliIntegrationRemove
> = {
  toResult: (result) => ({ command: "integration.remove", result }),
  toText: formatIntegrationRemove,
};

const STATUS_PRESENTER: NodeResultPresenter<
  CliIntegrationStatus["result"],
  CliIntegrationStatus
> = {
  toResult: (result) => ({ command: "integration.status", result }),
  toText: formatIntegrationStatus,
};

const runReads = (
  input: { readonly action: "plan" | "status"; readonly vendor: Vendor },
  rest: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    requirePositionals(parseOptions(rest, new Set()).positionals, 0);
    const operations = vendorOperations(context.dependencies, input.vendor, "");
    if (input.action === "plan")
      return operations.plan === undefined
        ? missingClient(context)
        : writeNodeResult(yield* operations.plan(), context, PLAN_PRESENTER);
    return operations.status === undefined
      ? missingClient(context)
      : writeNodeResult(yield* operations.status(), context, STATUS_PRESENTER);
  });

const runApply = (
  vendor: Vendor,
  rest: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = readCommandId(rest, ["--plan"]);
    const planId = parsed.options.get("--plan");
    if (planId === undefined)
      throw new CliArgumentError("Option '--plan' is required.");
    const commandId = yield* commandIdentifier(parsed.commandId);
    const { apply } = vendorOperations(context.dependencies, vendor, commandId);
    return apply === undefined
      ? missingClient(context)
      : writeNodeResult(
          yield* apply({ commandId, planId }),
          context,
          APPLY_PRESENTER,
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
    const commandId = yield* commandIdentifier(readCommandId(rest).commandId);
    const { remove } = vendorOperations(
      context.dependencies,
      input.vendor,
      commandId,
    );
    return remove === undefined
      ? missingClient(context)
      : writeNodeResult(yield* remove(), context, REMOVE_PRESENTER);
  });

type Action = "apply" | "plan" | "remove" | "status";

const integrationLeaf =
  (action: Action, vendor: Vendor) =>
  (tokens: readonly string[], context: CommandContext): CommandEffect =>
    action === "plan" || action === "status"
      ? runReads({ action, vendor }, tokens, context)
      : runMutations({ action, vendor }, tokens, context);

/** A person approves the exact vendor binary that executor Sessions launch. */
export const runPlanCodex = integrationLeaf("plan", "codex");
export const runStatusCodex = integrationLeaf("status", "codex");
export const runApplyCodex = integrationLeaf("apply", "codex");
export const runRemoveCodex = integrationLeaf("remove", "codex");
export const runPlanClaudeCode = integrationLeaf("plan", CLAUDE_CODE);
export const runStatusClaudeCode = integrationLeaf("status", CLAUDE_CODE);
export const runApplyClaudeCode = integrationLeaf("apply", CLAUDE_CODE);
export const runRemoveClaudeCode = integrationLeaf("remove", CLAUDE_CODE);
export const runPlanMaiaAgent = integrationLeaf("plan", MAIA_AGENT);
export const runStatusMaiaAgent = integrationLeaf("status", MAIA_AGENT);
export const runApplyMaiaAgent = integrationLeaf("apply", MAIA_AGENT);
export const runRemoveMaiaAgent = integrationLeaf("remove", MAIA_AGENT);
export const runPlanPi = integrationLeaf("plan", PI);
export const runStatusPi = integrationLeaf("status", PI);
export const runApplyPi = integrationLeaf("apply", PI);
export const runRemovePi = integrationLeaf("remove", PI);
export const runPlanAntigravity = integrationLeaf("plan", ANTIGRAVITY);
export const runStatusAntigravity = integrationLeaf("status", ANTIGRAVITY);
export const runApplyAntigravity = integrationLeaf("apply", ANTIGRAVITY);
export const runRemoveAntigravity = integrationLeaf("remove", ANTIGRAVITY);
export const runPlanGrokCli = integrationLeaf("plan", GROK_CLI);
export const runStatusGrokCli = integrationLeaf("status", GROK_CLI);
export const runApplyGrokCli = integrationLeaf("apply", GROK_CLI);
export const runRemoveGrokCli = integrationLeaf("remove", GROK_CLI);
