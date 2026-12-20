import {
  connectionUpkeepConfirmParametersSchema,
  type ConnectionUpkeepConfirmResult,
  type ConnectionUpkeepPreviewResult,
  EXECUTOR_IDS,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import {
  CliArgumentError,
  type CommandContext,
  type CommandEffect,
  confirmParameters,
  EXIT_CANCELLED,
  type ParsedOptions,
  parseOptions,
  readPipedPreview,
  requestedTwoPhaseMode,
  requirePositionals,
  TWO_PHASE_FLAGS,
} from "../../command-line/index.js";
import { commandIdentifier } from "../../local-node/index.js";
import {
  approvedByPerson,
  reportSetupFailure,
  required,
  write,
} from "../node-call/index.js";

const readPolicyChange = (parsed: ParsedOptions) => {
  const [executor, policy] = parsed.positionals;
  if (executor !== EXECUTOR_IDS.claudeCode && executor !== EXECUTOR_IDS.codex)
    throw new CliArgumentError("The CLI must be claude-code or codex-cli.");
  if (policy !== "auto" && policy !== "off" && policy !== "notify")
    throw new CliArgumentError(
      "The update policy must be auto, notify or off.",
    );
  return { executor, policy } as const;
};

const POLICY_EFFECT = {
  auto: "Maia updates a CLI npm installed for this user to each release at least 7 days old, and approves it.",
  notify: "Maia proposes updates in 'maia connection detect'.",
  off: "Maia stops proposing updates; detection still shows the facts.",
} as const;

const policyText = (plan: ConnectionUpkeepPreviewResult): string =>
  `${plan.executor}: update policy ${plan.current} -> ${plan.policy}. ${POLICY_EFFECT[plan.policy]}\n`;

const policyConfirmedText = (result: ConnectionUpkeepConfirmResult): string =>
  `${result.executor}: update policy ${result.policy} (receipt ${result.receipt.receiptId})\n`;

/** The confirmation takes the preview's proof and digest, not the revisions it saw. */
const confirmPolicy = (context: CommandContext, preview: object) =>
  Effect.gen(function* () {
    const parameters = yield* confirmParameters(
      connectionUpkeepConfirmParametersSchema,
      preview,
      ["authorizationRevision", "current", "policyRevision"],
    );
    return yield* required(
      context.dependencies.confirmConnectionUpkeep?.(parameters),
    );
  });

const previewPolicy = (
  context: CommandContext,
  parsed: ParsedOptions,
  change: ReturnType<typeof readPolicyChange>,
) =>
  Effect.flatMap(
    commandIdentifier(parsed.options.get("--command-id")),
    (commandId) =>
      required(
        context.dependencies.previewConnectionUpkeep?.({
          commandId,
          ...change,
        }),
      ),
  );

const writePolicySet = (
  context: CommandContext,
  result: ConnectionUpkeepConfirmResult,
  plan?: ConnectionUpkeepPreviewResult,
): number => {
  write(
    context,
    {
      command: "connection.update-policy.set",
      result: { ...(plan === undefined ? {} : { preview: plan }), result },
    },
    policyConfirmedText(result),
  );
  return 0;
};

/** The same policy again changes nothing, so it writes no receipt. */
const writePolicyUnchanged = (
  context: CommandContext,
  plan: ConnectionUpkeepPreviewResult,
): number => {
  write(
    context,
    { command: "connection.update-policy.set", result: { preview: plan } },
    `${plan.executor}: update policy is already ${plan.policy}; nothing changed.\n`,
  );
  return 0;
};

const writePolicyDryRun = (
  context: CommandContext,
  plan: ConnectionUpkeepPreviewResult,
): number => {
  write(
    context,
    { command: "connection.upkeep.preview", result: plan },
    `${policyText(plan)}Confirm with: maia --json connection update-policy set ${plan.executor} ${plan.policy} --dry-run | maia connection update-policy set --confirm-stdin\n`,
  );
  return 0;
};

const readPolicyRequest = (tokens: readonly string[]) => {
  const parsed = parseOptions(
    tokens,
    new Set(["--command-id"]),
    new Set(TWO_PHASE_FLAGS),
  );
  const requested = requestedTwoPhaseMode(parsed.flags);
  requirePositionals(parsed.positionals, requested === "confirm-stdin" ? 0 : 2);
  return { parsed, requested };
};

/**
 * `maia connection update-policy set <claude-code|codex-cli> <off|notify>`:
 * the Node previews the change, a person confirms (or `--yes`), then the Node
 * records it with a receipt. `--dry-run` prints the preview and
 * `--confirm-stdin` confirms one piped back.
 */
export const runConnectionUpdatePolicySet = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const { parsed, requested } = readPolicyRequest(tokens);
    if (requested === "confirm-stdin")
      return writePolicySet(
        context,
        yield* confirmPolicy(context, yield* readPipedPreview(context)),
      );
    const plan = yield* previewPolicy(
      context,
      parsed,
      readPolicyChange(parsed),
    );
    if (requested === "dry-run") return writePolicyDryRun(context, plan);
    if (plan.current === plan.policy)
      return writePolicyUnchanged(context, plan);
    if (
      !(yield* approvedByPerson(context, requested, [
        policyText(plan),
        "Change it?",
      ]))
    )
      return EXIT_CANCELLED;
    return writePolicySet(context, yield* confirmPolicy(context, plan), plan);
  }).pipe(Effect.catch(reportSetupFailure(context)));
