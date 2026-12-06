import {
  type WebhookChange,
  webhooksChangeConfirmParametersSchema,
  type WebhooksChangePreviewParameters,
  type WebhooksChangePreviewResult,
} from "@maiaos/sdk";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";

import {
  type OutputContext,
  writeNodeResult,
} from "../command-line/emit/index.js";
import {
  CliArgumentError,
  type OptionSpec,
  type ParsedOptions,
  parseOptionsWith,
  requirePositionals,
} from "../command-line/input/index.js";
import {
  confirmParameters,
  readTwoPhaseMode,
  runTwoPhase,
} from "../command-line/two-phase/index.js";
import type { CliNodeResult } from "../local-node/index.js";

import type { WebhooksCliDependencies } from "./client.js";
import {
  readAddChange,
  readRedeliverChange,
  readRemoveChange,
  readTestChange,
  readWebhooksDeliveries,
  readWebhooksList,
  WEBHOOK_OPTIONS,
} from "./input.js";
import { formatWebhooksResult, type WebhooksResult } from "./output/index.js";

/** What the webhooks leaves need of the CLI's context, kept structural so this file stays out of the command-tree cycle. */
type CommandContext = OutputContext & {
  readonly dependencies: WebhooksCliDependencies;
};

type CommandEffect = Effect.Effect<
  number,
  CliArgumentError,
  SecureRandom.SecureRandom
>;

const write =
  (context: CommandContext) =>
  (result: CliNodeResult<WebhooksResult>): number =>
    writeNodeResult(result, context, {
      toResult: (value) => ({ command: value.method, result: value }),
      toText: formatWebhooksResult,
    });

const unavailable = () => Effect.die(new Error("Missing webhooks client."));

/** `maia webhooks list`. */
export const runWebhooksList = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const list = context.dependencies.listWebhooks;
    if (list === undefined) return yield* unavailable();
    return write(context)(yield* list(readWebhooksList(tokens)));
  });

/** `maia webhooks deliveries [--webhook <id>] [--failed]`. */
export const runWebhooksDeliveries = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const list = context.dependencies.listWebhookDeliveries;
    if (list === undefined) return yield* unavailable();
    return write(context)(yield* list(readWebhooksDeliveries(tokens)));
  });

/** What a person reads before confirming a webhook change at a terminal. */
const describe = (preview: WebhooksChangePreviewResult): string =>
  formatWebhooksResult({ command: preview.method, result: preview });

type ChangeSpec = {
  readonly kind: WebhookChange["kind"];
  readonly options: OptionSpec;
  readonly question: string;
  readonly read: (
    parsed: ParsedOptions,
  ) => Effect.Effect<
    WebhooksChangePreviewParameters,
    CliArgumentError,
    SecureRandom.SecureRandom
  >;
};

type ConfirmChange = NonNullable<
  CommandContext["dependencies"]["confirmWebhookChange"]
>;

/** A preview confirms through the leaf of its own action: `remove` cannot confirm a redelivery. */
const confirmOwnKind =
  (kind: WebhookChange["kind"], confirm: ConfirmChange) => (preview: object) =>
    Effect.flatMap(
      confirmParameters(webhooksChangeConfirmParametersSchema, preview, [
        "current",
        "deletesDeliveries",
        "webhookId",
      ]),
      (parameters) =>
        parameters.change.kind === kind
          ? confirm(parameters)
          : Effect.fail(
              new CliArgumentError(
                `The piped preview is a ${parameters.change.kind} change; confirm it with 'maia webhooks ${parameters.change.kind} --confirm-stdin'.`,
              ),
            ),
    );

const runChange = (
  tokens: readonly string[],
  context: CommandContext,
  spec: ChangeSpec,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptionsWith(tokens, spec.options);
    const mode = readTwoPhaseMode(parsed.flags, context);
    if (mode === "confirm-stdin") requirePositionals(parsed.positionals, 0);
    const { confirmWebhookChange, previewWebhookChange } = context.dependencies;
    if (
      confirmWebhookChange === undefined ||
      previewWebhookChange === undefined
    )
      return yield* new CliArgumentError("Webhook changes are unavailable.");
    return yield* runTwoPhase({
      confirm: confirmOwnKind(spec.kind, confirmWebhookChange),
      context,
      mode,
      preview: () => Effect.flatMap(spec.read(parsed), previewWebhookChange),
      prompt: { describe, question: spec.question },
      writeConfirm: write(context),
      writePreview: write(context),
    });
  });

/** `maia webhooks add --url … --secret-env … --event …`. */
export const runWebhooksAdd = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  runChange(tokens, context, {
    kind: "add",
    options: WEBHOOK_OPTIONS.add,
    question: "Add this webhook?",
    read: readAddChange,
  });

/** `maia webhooks remove <webhook-id> --expected-revision <revision>`. */
export const runWebhooksRemove = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  runChange(tokens, context, {
    kind: "remove",
    options: WEBHOOK_OPTIONS.remove,
    question: "Remove this webhook and its deliveries?",
    read: readRemoveChange,
  });

/** `maia webhooks test <webhook-id> --expected-revision <revision>`. */
export const runWebhooksTest = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  runChange(tokens, context, {
    kind: "test",
    options: WEBHOOK_OPTIONS.test,
    question: "Send a test event to this webhook?",
    read: readTestChange,
  });

/** `maia webhooks redeliver <delivery-id> --expected-revision <revision>`. */
export const runWebhooksRedeliver = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  runChange(tokens, context, {
    kind: "redeliver",
    options: WEBHOOK_OPTIONS.redeliver,
    question: "Send this delivery again?",
    read: readRedeliverChange,
  });
