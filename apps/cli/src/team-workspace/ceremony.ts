import {
  type ProtocolError,
  type ReceiptGetResult,
  TEAM_WORKSPACE_BOOTSTRAP_PREVIEW_TTL_MILLISECONDS,
  type TeamWorkspaceBootstrapApplyParameters,
  type TeamWorkspaceBootstrapApplyResult,
  teamWorkspaceBootstrapApplyResultSchema,
  type TeamWorkspaceBootstrapPreviewParameters,
  type TeamWorkspaceBootstrapPreviewResult,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";

import {
  CliArgumentError,
  type CliDependencies,
  type CommandContext,
  EXIT_CANCELLED,
  reportError,
  writeNodeResult,
} from "../command-line/index.js";
import type {
  CliMutationRecovery,
  CliNodeResult,
} from "../local-node/index.js";

import { confirmationFrame, confirmationPhrase } from "./confirmation.js";
import type { BootstrapNode } from "./launcher.js";
import {
  describePreview,
  formatBootstrapOutput,
  toBootstrapOutput,
} from "./output.js";
import type { TerminalAnswer } from "./terminal.js";

export type BootstrapDependencies = Required<
  Pick<
    CliDependencies,
    | "applyBootstrap"
    | "confirmOnTerminal"
    | "getReceipt"
    | "previewBootstrap"
    | "startBootstrapNode"
  >
>;

export type Ceremony = {
  readonly context: CommandContext;
  readonly dependencies: BootstrapDependencies;
  readonly node: BootstrapNode;
  readonly parameters: TeamWorkspaceBootstrapPreviewParameters;
  readonly profile: string;
  readonly sent: Ref.Ref<boolean>;
};

type Preview = TeamWorkspaceBootstrapPreviewResult;
type Applied = TeamWorkspaceBootstrapApplyResult;

const READY_DEADLINE = "30 seconds";
const READY_INTERVAL = "100 millis";
const DEFINITE_REFUSALS: ReadonlySet<string> = new Set([
  "bootstrap_authority_unavailable",
  "bootstrap_binding_mismatch",
  "bootstrap_confirmation_required",
  "bootstrap_preview_expired",
]);
const RESERVED_IDENTIFIERS = [
  "clientId",
  "deviceId",
  "nodeId",
  "teamWorkspaceId",
  "userId",
] as const;

export const nodeUnavailable = (message: string): ProtocolError => ({
  code: "node_unavailable",
  message,
  retryable: true,
});

const failed = <TValue>(error: ProtocolError): CliNodeResult<TValue> => ({
  error,
  ok: false,
});

const integrityFailed = <TValue>(message: string): CliNodeResult<TValue> =>
  failed({ code: "bootstrap_integrity_failed", message, retryable: false });

const previewWhenReady = (ceremony: Ceremony) =>
  Effect.suspend(() =>
    ceremony.dependencies.previewBootstrap(ceremony.parameters),
  ).pipe(
    Effect.repeat({
      schedule: Schedule.spaced(READY_INTERVAL),
      until: (result) => result.ok || result.error.code !== "node_unavailable",
    }),
    Effect.timeoutOrElse({
      duration: READY_DEADLINE,
      orElse: () =>
        Effect.succeed(
          failed<Preview>(
            nodeUnavailable("The Node did not become ready in 30 seconds."),
          ),
        ),
    }),
  );

const askPerson = (ceremony: Ceremony, preview: Preview) =>
  ceremony.dependencies
    .confirmOnTerminal({
      description: describePreview({
        ownerDisplayName: ceremony.parameters.ownerDisplayName,
        preview,
        profile: ceremony.profile,
        workspaceName: ceremony.parameters.workspaceName,
      }),
      expected: confirmationPhrase(preview),
    })
    .pipe(
      Effect.timeoutOrElse({
        duration: TEAM_WORKSPACE_BOOTSTRAP_PREVIEW_TTL_MILLISECONDS,
        orElse: () => Effect.succeed("expired" as const),
      }),
    );

const withoutApproval = (
  ceremony: Ceremony,
  answer: "expired" | Exclude<TerminalAnswer, "confirmed">,
) => {
  const { context } = ceremony;
  if (answer === "unavailable")
    return Effect.fail(
      new CliArgumentError(
        "No controlling terminal: run this command in a terminal. A pipe or redirect cannot confirm.",
      ),
    );
  if (answer === "expired")
    return Effect.succeed(
      reportError(
        {
          code: "bootstrap_preview_expired",
          message:
            "The preview expired before it was confirmed; run the command again.",
          retryable: false,
        },
        context,
      ),
    );
  return Effect.sync(() => {
    context.io.stderr("Cancelled; nothing changed.\n");
    return EXIT_CANCELLED;
  });
};

const matchesPreview = (result: Applied, preview: Preview): boolean =>
  result.commandId === preview.commandId &&
  result.inputDigest === preview.inputDigest &&
  result.previewId === preview.previewId &&
  RESERVED_IDENTIFIERS.every((key) => result[key] === preview[key]);

const settle = (
  result: CliNodeResult<Applied>,
  preview: Preview,
): CliNodeResult<Applied> =>
  result.ok && !matchesPreview(result.value, preview)
    ? integrityFailed("The Node's result does not match the confirmed preview.")
    : result;

const recovered = (
  receipt: ReceiptGetResult,
  preview: Preview,
): CliNodeResult<Applied> => {
  const parsed = Predicate.isObject(receipt.result)
    ? teamWorkspaceBootstrapApplyResultSchema.safeParse({
        ...receipt.result,
        receipt: receipt.receipt,
      })
    : { success: false as const };
  return parsed.success
    ? settle({ ok: true, value: parsed.data }, preview)
    : integrityFailed("The stored receipt is not this bootstrap's result.");
};

const afterRetry = (
  result: CliNodeResult<Applied>,
  unknown: CliNodeResult<Applied>,
): CliNodeResult<Applied> => {
  if (result.ok) return result;
  const { code } = result.error;
  if (code === "bootstrap_already_completed")
    return integrityFailed(
      "The Node is owned but holds no receipt for this command; bootstrap is not repeated.",
    );
  return DEFINITE_REFUSALS.has(code) ? result : unknown;
};

const applyParametersFor = (
  parameters: TeamWorkspaceBootstrapPreviewParameters,
  preview: Preview,
): TeamWorkspaceBootstrapApplyParameters => ({
  ...parameters,
  inputDigest: preview.inputDigest,
  previewId: preview.previewId,
});

const reconcile = (
  ceremony: Ceremony,
  preview: Preview,
  unknown: CliNodeResult<Applied>,
) =>
  Effect.gen(function* () {
    const { dependencies, parameters } = ceremony;
    const receipt = yield* Effect.suspend(() =>
      dependencies.getReceipt(parameters.commandId),
    );
    if (receipt.ok) return recovered(receipt.value, preview);
    if (receipt.error.code !== "resource_not_found") return unknown;
    const retried = yield* Effect.suspend(() =>
      dependencies.applyBootstrap(applyParametersFor(parameters, preview)),
    );
    return settle(afterRetry(retried, unknown), preview);
  });

const applyOnce = (ceremony: Ceremony, preview: Preview) =>
  Effect.suspend(() =>
    ceremony.dependencies.applyBootstrap(
      applyParametersFor(ceremony.parameters, preview),
    ),
  ).pipe(
    Effect.flatMap((result) =>
      !result.ok && result.error.code === "outcome_unknown"
        ? reconcile(ceremony, preview, result)
        : Effect.succeed(settle(result, preview)),
    ),
  );

export const recoveryFor = ({
  parameters,
  profile,
}: Pick<Ceremony, "parameters" | "profile">): CliMutationRecovery => ({
  commandId: parameters.commandId,
  profile,
});

const withRecovery = (
  result: CliNodeResult<Applied>,
  ceremony: Ceremony,
): CliNodeResult<Applied> =>
  !result.ok && result.recovery !== undefined
    ? { ...result, recovery: recoveryFor(ceremony) }
    : result;

const confirmAndApply = (ceremony: Ceremony, preview: Preview) =>
  ceremony.node.sendConfirmation(confirmationFrame(preview)).pipe(
    Effect.matchEffect({
      onFailure: (error) =>
        Effect.succeed(
          reportError(
            {
              code: "bootstrap_channel_invalid",
              message: error.message,
              retryable: false,
            },
            ceremony.context,
          ),
        ),
      onSuccess: () =>
        Ref.set(ceremony.sent, true).pipe(
          Effect.andThen(applyOnce(ceremony, preview)),
          Effect.map((result) =>
            writeNodeResult(withRecovery(result, ceremony), ceremony.context, {
              toResult: toBootstrapOutput,
              toText: formatBootstrapOutput,
            }),
          ),
        ),
    }),
  );

export const runCeremony = (ceremony: Ceremony) =>
  Effect.gen(function* () {
    const previewed = yield* previewWhenReady(ceremony);
    if (!previewed.ok) return reportError(previewed.error, ceremony.context);
    const answer = yield* askPerson(ceremony, previewed.value);
    return answer === "confirmed"
      ? yield* confirmAndApply(ceremony, previewed.value)
      : yield* withoutApproval(ceremony, answer);
  });
