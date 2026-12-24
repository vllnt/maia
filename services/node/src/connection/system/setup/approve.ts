import {
  EXECUTOR_IDS,
  integrationApplyClaudeCodeResultSchema,
  integrationApplyCodexResultSchema,
  integrationApplyPiResultSchema,
  integrationPlanClaudeCodeResultSchema,
  integrationPlanCodexResultSchema,
  integrationPlanPiResultSchema,
} from "@maiaos/protocol";
import { Effect } from "effect";

import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";

import {
  type ApprovedExecutor,
  derivedCommandId,
  parsed,
  type SystemSetupServices,
} from "./services.js";

type CommandIds = { readonly apply: string; readonly plan: string };

/** Not retryable: the confirmation spent its proof; a new preview shows what changed. */
export const changedSincePreview = () =>
  makeNodeRuntimeError(
    "storage_conflict",
    "The installed CLIs or Maia's accounts changed since the preview; run setup again.",
  );

const approveCodex = Effect.fn("Connection.approveSystemCodex")(function* (
  services: SystemSetupServices,
  commandIds: CommandIds,
) {
  const planned = yield* parsed(
    integrationPlanCodexResultSchema,
    yield* services.integration(
      {
        method: "integration.plan.codex",
        parameters: { integration: "codex" },
      },
      commandIds.plan,
    ),
  );
  const parameters = {
    commandId: commandIds.apply,
    planId: planned.plan.planId,
  };
  const applied = yield* parsed(
    integrationApplyCodexResultSchema,
    yield* services.integration(
      { method: "integration.apply.codex", parameters },
      commandIds.apply,
    ),
  );
  return applied.receipt;
});

const approveClaudeCode = Effect.fn("Connection.approveSystemClaudeCode")(
  function* (services: SystemSetupServices, commandIds: CommandIds) {
    const planned = yield* parsed(
      integrationPlanClaudeCodeResultSchema,
      yield* services.integration(
        {
          method: "integration.plan.claude-code",
          parameters: { integration: EXECUTOR_IDS.claudeCode },
        },
        commandIds.plan,
      ),
    );
    const parameters = {
      commandId: commandIds.apply,
      planId: planned.plan.planId,
    };
    const applied = yield* parsed(
      integrationApplyClaudeCodeResultSchema,
      yield* services.integration(
        { method: "integration.apply.claude-code", parameters },
        commandIds.apply,
      ),
    );
    return applied.receipt;
  },
);

/** Applies pi's approval to the binary the preview hashed, and refuses any other. */
export const approvePi = Effect.fn("Connection.approveSystemPi")(function* (
  services: SystemSetupServices,
  commandIds: CommandIds,
  expectedSha256?: string,
) {
  const planned = yield* parsed(
    integrationPlanPiResultSchema,
    yield* services.integration(
      {
        method: "integration.plan.pi",
        parameters: { integration: EXECUTOR_IDS.pi },
      },
      commandIds.plan,
    ),
  );
  if (planned.plan.target.executableSha256 !== expectedSha256)
    return yield* Effect.fail(changedSincePreview());
  const parameters = {
    commandId: commandIds.apply,
    planId: planned.plan.planId,
  };
  const applied = yield* parsed(
    integrationApplyPiResultSchema,
    yield* services.integration(
      { method: "integration.apply.pi", parameters },
      commandIds.apply,
    ),
  );
  return applied.receipt;
});

export const commandIdsOf = (
  commandId: string,
  executor: ApprovedExecutor,
): CommandIds => ({
  apply: derivedCommandId(commandId, executor, "approve"),
  plan: derivedCommandId(commandId, executor, "plan"),
});

/** Plans and applies the approval as `maia integration apply <executor>` would; pi needs its previewed hash, so it fails here. */
export const approve = (
  services: SystemSetupServices,
  commandId: string,
  executor: ApprovedExecutor,
) => {
  const commandIds = commandIdsOf(commandId, executor);
  if (executor === EXECUTOR_IDS.pi) return approvePi(services, commandIds);
  return executor === EXECUTOR_IDS.codex
    ? approveCodex(services, commandIds)
    : approveClaudeCode(services, commandIds);
};
