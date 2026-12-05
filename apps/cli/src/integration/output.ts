import type {
  IntegrationApplyAntigravityResult,
  IntegrationApplyClaudeCodeResult,
  IntegrationApplyCodexResult,
  IntegrationApplyGrokCliResult,
  IntegrationApplyMaiaAgentResult,
  IntegrationApplyPiResult,
  IntegrationApplyPiRpcResult,
  IntegrationPlanAntigravityResult,
  IntegrationPlanClaudeCodeResult,
  IntegrationPlanCodexResult,
  IntegrationPlanGrokCliResult,
  IntegrationPlanMaiaAgentResult,
  IntegrationPlanPiResult,
  IntegrationPlanPiRpcResult,
  IntegrationRemoveAntigravityResult,
  IntegrationRemoveClaudeCodeResult,
  IntegrationRemoveCodexResult,
  IntegrationRemoveGrokCliResult,
  IntegrationRemoveMaiaAgentResult,
  IntegrationRemovePiResult,
  IntegrationRemovePiRpcResult,
  IntegrationStatusAntigravityResult,
  IntegrationStatusClaudeCodeResult,
  IntegrationStatusCodexResult,
  IntegrationStatusGrokCliResult,
  IntegrationStatusMaiaAgentResult,
  IntegrationStatusPiResult,
  IntegrationStatusPiRpcResult,
} from "@maiaos/sdk";

export type CliIntegrationPlan = {
  readonly command: "integration.plan";
  readonly result:
    | IntegrationPlanAntigravityResult
    | IntegrationPlanClaudeCodeResult
    | IntegrationPlanCodexResult
    | IntegrationPlanGrokCliResult
    | IntegrationPlanMaiaAgentResult
    | IntegrationPlanPiResult
    | IntegrationPlanPiRpcResult;
};
export type CliIntegrationApply = {
  readonly command: "integration.apply";
  readonly result:
    | IntegrationApplyAntigravityResult
    | IntegrationApplyClaudeCodeResult
    | IntegrationApplyCodexResult
    | IntegrationApplyGrokCliResult
    | IntegrationApplyMaiaAgentResult
    | IntegrationApplyPiResult
    | IntegrationApplyPiRpcResult;
};
export type CliIntegrationRemove = {
  readonly command: "integration.remove";
  readonly result:
    | IntegrationRemoveAntigravityResult
    | IntegrationRemoveClaudeCodeResult
    | IntegrationRemoveCodexResult
    | IntegrationRemoveGrokCliResult
    | IntegrationRemoveMaiaAgentResult
    | IntegrationRemovePiResult
    | IntegrationRemovePiRpcResult;
};
export type CliIntegrationStatus = {
  readonly command: "integration.status";
  readonly result:
    | IntegrationStatusAntigravityResult
    | IntegrationStatusClaudeCodeResult
    | IntegrationStatusCodexResult
    | IntegrationStatusGrokCliResult
    | IntegrationStatusMaiaAgentResult
    | IntegrationStatusPiResult
    | IntegrationStatusPiRpcResult;
};

/** The plan names the exact executable a person approves, and how to apply it. */
export const formatIntegrationPlan = ({
  result,
}: CliIntegrationPlan): string => {
  const { integration, plan } = result;
  const { expiresAt, planId, target } = plan;
  const identity =
    target.adapter === "pi-rpc"
      ? target.packageClosure.closureSha256
      : `${target.executablePath}\t${target.executableSha256}`;
  return `${integration}\tplanned\t${planId}\t${expiresAt}\t${identity}\nnext: maia integration apply ${integration} --plan ${planId}\n`;
};

export const formatIntegrationApply = ({
  result,
}: CliIntegrationApply): string =>
  `${result.integration}\t${result.authorization.state}\t${result.authorization.revision}\n`;

/**
 * A remove that settles cleanup_unknown again means the running Node still
 * holds a tree it fenced, which it forgets when it restarts.
 */
export const formatIntegrationRemove = ({
  result,
}: CliIntegrationRemove): string => {
  const recovery =
    result.outcome === "cleanup_unknown"
      ? `\nnext: end any leftover ${result.integration} or maia-process-host process, restart the Node, then maia integration remove ${result.integration} once more, plan and apply`
      : "";
  return `${result.integration}\t${result.outcome}\t${result.authorization.revision}${recovery}\n`;
};

export const formatIntegrationStatus = ({
  result,
}: CliIntegrationStatus): string => {
  const [item] = result.items;
  if (!item.authorizationAvailable)
    return `${result.integration}\tunavailable\t${item.reason}\t${item.nextAction}\n`;
  const recovery =
    item.nextAction === "inspect_cleanup_unknown"
      ? `\nnext: end any leftover ${result.integration} or maia-process-host process, then maia integration remove ${result.integration}; if it settles cleanup_unknown again, restart the Node and remove once more; then plan and apply`
      : "";
  return `${result.integration}\t${item.authorization.state}\t${item.authorization.revision}\t${item.nextAction}${recovery}\n`;
};
