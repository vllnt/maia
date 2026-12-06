import {
  type RoutineTriggerCreateConfirmParameters,
  routineTriggerCreateConfirmParametersSchema,
  type RoutineTriggerCreateConfirmResult,
  type RoutineTriggerCreatePreviewParameters,
  type RoutineTriggerCreatePreviewResult,
  type RoutineTriggerDisableParameters,
  type RoutineTriggerDisableResult,
  type RoutineTriggerListParameters,
  type RoutineTriggerListResult,
} from "@maiaos/sdk";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";

import {
  type OutputContext,
  writeNodeResult,
} from "../../command-line/emit/index.js";
import {
  CliArgumentError,
  type ParsedOptions,
  parseOptionsWith,
  requirePositionals,
} from "../../command-line/input/index.js";
import {
  confirmationOf,
  readTwoPhaseMode,
  runTwoPhase,
  type TwoPhaseMode,
} from "../../command-line/two-phase/index.js";
import type { CliNodeEffect, CliNodeResult } from "../../local-node/index.js";

import {
  type CliRoutineTriggerResult,
  formatRoutineTriggerResult,
  type RoutineTriggerResult,
} from "./format.js";
import {
  readSecret,
  readTriggerAdd,
  readTriggerDisable,
  readTriggerList,
  TRIGGER_ADD_OPTIONS,
} from "./input.js";

/** What the trigger leaves need of the CLI's context, kept structural so this folder stays out of the command-tree cycle. */
type CommandContext = OutputContext & {
  readonly dependencies: {
    readonly confirmRoutineTriggerCreate?: (
      input: RoutineTriggerCreateConfirmParameters,
    ) => CliNodeEffect<RoutineTriggerCreateConfirmResult>;
    readonly disableRoutineTrigger?: (
      input: RoutineTriggerDisableParameters,
    ) => CliNodeEffect<RoutineTriggerDisableResult>;
    readonly listRoutineTriggers?: (
      input: RoutineTriggerListParameters,
    ) => CliNodeEffect<RoutineTriggerListResult>;
    readonly previewRoutineTriggerCreate?: (
      input: RoutineTriggerCreatePreviewParameters,
    ) => CliNodeEffect<RoutineTriggerCreatePreviewResult>;
  };
};

type CommandEffect = Effect.Effect<
  number,
  CliArgumentError,
  SecureRandom.SecureRandom
>;

const write = (
  result: CliNodeResult<RoutineTriggerResult>,
  context: CommandContext,
): number =>
  writeNodeResult(result, context, {
    toResult: (value): CliRoutineTriggerResult => ({
      command: value.method,
      result: value,
    }),
    toText: formatRoutineTriggerResult,
  });

const missing = () => Effect.die(new Error("Missing routine client."));

const run = <TInput>(
  operation:
    ((input: TInput) => CliNodeEffect<RoutineTriggerResult>) | undefined,
  input: Effect.Effect<TInput, never, SecureRandom.SecureRandom>,
  context: CommandContext,
): CommandEffect =>
  operation === undefined
    ? missing()
    : input.pipe(
        Effect.flatMap(operation),
        Effect.map((result) => write(result, context)),
      );

/** `maia routine trigger list --routine <routine-id>`. */
export const runTriggerList = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.suspend(() =>
    run(
      context.dependencies.listRoutineTriggers,
      Effect.succeed(readTriggerList(tokens)),
      context,
    ),
  );

/** `maia routine trigger disable <trigger-id>`: reversible, so the revision guards it and no preview precedes it. */
export const runTriggerDisable = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.suspend(() =>
    run(
      context.dependencies.disableRoutineTrigger,
      readTriggerDisable(tokens),
      context,
    ),
  );

const INVALID_CONFIRMATION =
  "The confirmation is invalid: check the preview, and that the signing secret is one line of 32 to 256 printable ASCII characters with no spaces.";

/** Replaces each copy of the secret in a Node error message, so a message that quotes it never prints it. */
const withoutSecret = (
  result: CliNodeResult<RoutineTriggerResult>,
  secret: string,
): CliNodeResult<RoutineTriggerResult> =>
  result.ok
    ? result
    : {
        ...result,
        error: {
          ...result.error,
          message: result.error.message.replaceAll(secret, "[redacted]"),
        },
      };

type ConfirmCreate = NonNullable<
  CommandContext["dependencies"]["confirmRoutineTriggerCreate"]
>;

/**
 * The confirmation takes the preview's fields and the secret, from
 * `--secret-stdin` or from the piped preview. A refusal names the rules,
 * never the value.
 */
const confirmCreate =
  (confirm: ConfirmCreate, secret?: string) => (preview: object) => {
    const parameters = routineTriggerCreateConfirmParametersSchema.safeParse({
      ...confirmationOf(preview, ["triggerId"]),
      ...(secret === undefined ? {} : { signingSecret: secret }),
    });
    return parameters.success
      ? Effect.map(confirm(parameters.data), (result) =>
          withoutSecret(result, parameters.data.signingSecret),
        )
      : Effect.fail(new CliArgumentError(INVALID_CONFIRMATION));
  };

/** What one `add` run does: its mode, and the secret when `--secret-stdin` gave one. */
type AddSettings = {
  readonly mode: Exclude<TwoPhaseMode, "prompt">;
  readonly secret?: string;
};

/** One call's two phases on the Node `context` reaches. */
const runAdd = (
  tokens: readonly string[],
  context: CommandContext,
  { mode, secret }: AddSettings,
): CommandEffect => {
  const { confirmRoutineTriggerCreate, previewRoutineTriggerCreate } =
    context.dependencies;
  if (
    confirmRoutineTriggerCreate === undefined ||
    previewRoutineTriggerCreate === undefined
  )
    return missing();
  return runTwoPhase({
    confirm: confirmCreate(confirmRoutineTriggerCreate, secret),
    context,
    mode,
    preview: () =>
      Effect.flatMap(
        readTriggerAdd(parseOptionsWith(tokens, TRIGGER_ADD_OPTIONS), tokens),
        previewRoutineTriggerCreate,
      ),
    writeConfirm: (result) => write(result, context),
    writePreview: (result) => write(result, context),
  });
};

/** The secret rides `--secret-stdin` with `--yes` alone; a piped preview carries its own. */
const requireAddFlags = (
  parsed: ParsedOptions,
  mode: Exclude<TwoPhaseMode, "prompt">,
): void => {
  requirePositionals(parsed.positionals, mode === "confirm-stdin" ? 0 : 1);
  const readsSecret = parsed.flags.has("--secret-stdin");
  if (mode === "yes" && !readsSecret)
    throw new CliArgumentError(
      "Option '--secret-stdin' is required with '--yes': the signing secret enters on standard input only.",
    );
  if (mode !== "yes" && readsSecret)
    throw new CliArgumentError(
      "Option '--secret-stdin' goes with '--yes' only; '--confirm-stdin' takes 'signingSecret' in the piped preview.",
    );
};

/**
 * `maia routine trigger add <routine-id>`: `--dry-run` previews, `--yes
 * --secret-stdin` previews and confirms with the secret from standard input,
 * and `--confirm-stdin` confirms a piped preview that carries `signingSecret`.
 * No prompt can take a secret, so a person at a terminal names a flag too.
 * `onPipedPreview` runs a piped confirmation on the Node that holds the routine
 * the preview names: the caller owns the routing, so this folder imports none.
 */
export const runTriggerAdd = (
  tokens: readonly string[],
  context: CommandContext,
  onPipedPreview: (
    run: (bound: CommandContext) => CommandEffect,
  ) => CommandEffect,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptionsWith(tokens, TRIGGER_ADD_OPTIONS);
    const mode = readTwoPhaseMode(parsed.flags, context);
    if (mode === "prompt")
      return yield* new CliArgumentError(
        "A signing secret enters on standard input, so no prompt confirms this: add '--dry-run', '--yes --secret-stdin' or '--confirm-stdin'.",
      );
    requireAddFlags(parsed, mode);
    if (mode === "confirm-stdin")
      return yield* onPipedPreview((bound) => runAdd(tokens, bound, { mode }));
    return yield* mode === "yes"
      ? Effect.flatMap(readSecret(context), (secret) =>
          runAdd(tokens, context, { mode, secret }),
        )
      : runAdd(tokens, context, { mode });
  });
