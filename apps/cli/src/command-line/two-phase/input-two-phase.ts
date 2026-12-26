import * as Effect from "effect/Effect";

import type { CliNodeResult } from "../../local-node/index.js";
import { decodeJsonText, type OutputContext } from "../emit/index.js";
import {
  CliArgumentError,
  parseOptions,
  recoverStdin,
  requirePositionals,
} from "../input/index.js";

import {
  confirmParameters,
  requestedTwoPhaseMode,
  runTwoPhase,
  TWO_PHASE_FLAGS,
  type TwoPhaseMode,
} from "./two-phase.js";

type SafeParser<TValue> = {
  readonly safeParse: (
    input: unknown,
  ) =>
    | { readonly data: TValue; readonly success: true }
    | { readonly error?: unknown; readonly success: false };
};

/**
 * An unverified confirmation names the command ID it sent, never one the
 * answer claims, so `maia receipt show` reconciles the right command.
 */
const withRecovery = <TValue>(
  result: CliNodeResult<TValue>,
  parameters: unknown,
): CliNodeResult<TValue> => {
  if (result.ok || result.error.code !== "outcome_unknown") return result;
  const commandId: unknown =
    typeof parameters === "object" && parameters !== null
      ? Reflect.get(parameters, "commandId")
      : undefined;
  const { recovery: _claimed, ...failure } = result;
  return typeof commandId === "string"
    ? { ...failure, recovery: { commandId } }
    : failure;
};

/** A two-phase leaf whose preview input is JSON on standard input. */
export type InputTwoPhaseSpec<
  TPreviewParameters,
  TPreview extends object,
  TConfirmParameters,
  TConfirm,
  TRequirements,
> = {
  readonly confirm?: (
    parameters: TConfirmParameters,
  ) => Effect.Effect<CliNodeResult<TConfirm>, never, TRequirements>;
  readonly confirmSchema: SafeParser<TConfirmParameters>;
  readonly context: OutputContext;
  /** The message for an input the preview schema refuses, from its error and the input; without it, "The <label> is invalid." */
  readonly invalidInput?: (error: unknown, input: unknown) => string;
  readonly label: string;
  readonly preview?: (
    parameters: TPreviewParameters,
  ) => Effect.Effect<CliNodeResult<TPreview>, never, TRequirements>;
  /** Preview-side fields the confirmation omits, beyond issue and expiry times. */
  readonly previewOnly?: readonly string[];
  readonly previewSchema: SafeParser<TPreviewParameters>;
  readonly tokens: readonly string[];
  readonly write: (result: CliNodeResult<TConfirm | TPreview>) => number;
};

const unavailableOperation = (label: string) =>
  new CliArgumentError(`This CLI cannot send the ${label}.`);

/** Reads and checks the preview input, then asks the Node for its preview. */
const previewFromStdin = <TPreviewParameters, TPreview, TRequirements>(
  context: OutputContext,
  spec: {
    readonly invalidInput?: (error: unknown, input: unknown) => string;
    readonly label: string;
    readonly preview?: (
      parameters: TPreviewParameters,
    ) => Effect.Effect<CliNodeResult<TPreview>, never, TRequirements>;
    readonly previewSchema: SafeParser<TPreviewParameters>;
  },
): Effect.Effect<CliNodeResult<TPreview>, CliArgumentError, TRequirements> =>
  Effect.gen(function* () {
    const invalid = () => new CliArgumentError(`The ${spec.label} is invalid.`);
    const stdin = context.io.stdin;
    if (stdin === undefined) return yield* invalid();
    const text = yield* recoverStdin(
      stdin({ label: spec.label, maxBytes: 8192, maxChunks: 32 }),
      invalid,
    );
    const document = yield* decodeJsonText(text, invalid);
    const input = spec.previewSchema.safeParse(document);
    if (!input.success)
      return yield* spec.invalidInput === undefined
        ? invalid()
        : new CliArgumentError(spec.invalidInput(input.error, document));
    return spec.preview === undefined
      ? yield* unavailableOperation(spec.label)
      : yield* spec.preview(input.data);
  });

/** Checks a preview's confirmation fields and sends them, naming the command ID sent. */
const confirmPreview = <TConfirmParameters, TConfirm, TRequirements>(
  spec: {
    readonly confirm?: (
      parameters: TConfirmParameters,
    ) => Effect.Effect<CliNodeResult<TConfirm>, never, TRequirements>;
    readonly confirmSchema: SafeParser<TConfirmParameters>;
    readonly label: string;
    readonly previewOnly?: readonly string[];
  },
  previewed: object,
): Effect.Effect<CliNodeResult<TConfirm>, CliArgumentError, TRequirements> =>
  Effect.flatMap(
    confirmParameters(spec.confirmSchema, previewed, spec.previewOnly),
    (parameters) =>
      spec.confirm === undefined
        ? Effect.fail(unavailableOperation(spec.label))
        : Effect.map(spec.confirm(parameters), (result) =>
            withRecovery(result, parameters),
          ),
  );

/**
 * Reads the input-stdin leaf's flags. Its request arrives on standard input,
 * so no person can answer a prompt: `--input-stdin --dry-run` previews,
 * `--confirm-stdin` confirms that preview piped back, and `--input-stdin
 * --yes` previews and confirms at once.
 */
export const readInputMode = (
  tokens: readonly string[],
): Exclude<TwoPhaseMode, "prompt"> => {
  const parsed = parseOptions(
    tokens,
    new Set(),
    new Set(["--input-stdin", ...TWO_PHASE_FLAGS]),
  );
  requirePositionals(parsed.positionals, 0);
  const mode = requestedTwoPhaseMode(parsed.flags);
  const input = parsed.flags.has("--input-stdin");
  if (mode === "confirm-stdin" && !input) return mode;
  if ((mode === "dry-run" || mode === "yes") && input) return mode;
  throw new CliArgumentError(
    mode === "confirm-stdin"
      ? "Use one of '--input-stdin' or '--confirm-stdin'."
      : "Preview with '--input-stdin --dry-run', pipe that preview to '--confirm-stdin', or confirm at once with '--input-stdin --yes'.",
  );
};

/**
 * A two-phase leaf whose preview input is JSON on standard input:
 * `--input-stdin --dry-run` previews, `--confirm-stdin` confirms that preview
 * piped back, and `--input-stdin --yes` does both. Standard input carries the
 * request, so it never prompts.
 */
export const runInputTwoPhase = <
  TPreviewParameters,
  TPreview extends object,
  TConfirmParameters,
  TConfirm,
  TRequirements,
>(
  spec: InputTwoPhaseSpec<
    TPreviewParameters,
    TPreview,
    TConfirmParameters,
    TConfirm,
    TRequirements
  >,
): Effect.Effect<number, CliArgumentError, TRequirements> =>
  Effect.suspend(() =>
    runTwoPhase({
      confirm: (previewed) => confirmPreview(spec, previewed),
      context: spec.context,
      mode: readInputMode(spec.tokens),
      preview: () => previewFromStdin(spec.context, spec),
      writeConfirm: spec.write,
      writePreview: spec.write,
    }),
  );
