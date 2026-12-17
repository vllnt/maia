import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";

import type { CliNodeResult } from "../../local-node/index.js";
import { decodeJsonText, type OutputContext } from "../emit/index.js";
import {
  CliArgumentError,
  parseOptions,
  recoverStdin,
  replayStdin,
  requirePositionals,
} from "../input/index.js";

/**
 * How a two-phase leaf confirms: `prompt` asks the person at the terminal;
 * `dry-run` stops after the Node's preview; `confirm-stdin` confirms a
 * preview piped back; `yes` previews, then confirms with the digest that
 * preview returned, in one run.
 */
export type TwoPhaseMode = "confirm-stdin" | "dry-run" | "prompt" | "yes";

/** The flags every two-phase leaf takes: the one confirmation contract (CLI-1b). */
export const TWO_PHASE_FLAGS: readonly string[] = [
  "--confirm-stdin",
  "--dry-run",
  "--yes",
];

/** A person can answer a prompt: a terminal, no `--json`, no `--no-input`. */
export const canPrompt = (context: OutputContext): boolean =>
  context.io.interactive === true &&
  context.io.prompt !== undefined &&
  !context.json;

/** The confirmation flag a leaf got, if any; two of them are a usage error. */
export const requestedTwoPhaseMode = (
  flags: ReadonlySet<string>,
): Exclude<TwoPhaseMode, "prompt"> | undefined => {
  const chosen = TWO_PHASE_FLAGS.filter((flag) => flags.has(flag));
  if (chosen.length > 1)
    throw new CliArgumentError(
      `Use one of ${TWO_PHASE_FLAGS.map((flag) => `'${flag}'`).join(", ")}.`,
    );
  const [flag] = chosen;
  if (flag === "--dry-run") return "dry-run";
  if (flag === "--confirm-stdin") return "confirm-stdin";
  return flag === "--yes" ? "yes" : undefined;
};

/** Without a flag a person at a terminal confirms; anywhere else the leaf names its flags. */
export const promptOrRefuse = (context: OutputContext): "prompt" => {
  if (canPrompt(context)) return "prompt";
  throw new CliArgumentError(
    "No person can confirm here: preview with '--dry-run', then pipe that preview to '--confirm-stdin', or confirm at once with '--yes'.",
  );
};

/**
 * Reads the leaf's confirmation flags. Without one, a person at a terminal
 * confirms; anywhere else the leaf fails and names its flags.
 */
export const readTwoPhaseMode = (
  flags: ReadonlySet<string>,
  context: OutputContext,
): TwoPhaseMode => requestedTwoPhaseMode(flags) ?? promptOrRefuse(context);

/** A piped preview's bounds, the largest input a two-phase leaf reads. */
const PIPED_PREVIEW = {
  label: "preview",
  maxBytes: 64 * 1024,
  maxChunks: 256,
} as const;

const invalidPreview = () =>
  new CliArgumentError(
    "The piped preview is invalid; pipe the output of the same command with '--json --dry-run'.",
  );

/** The `--json --dry-run` envelope, its result, or the preview alone. */
const unwrapPreview = (value: unknown): unknown => {
  const envelope =
    typeof value === "object" && value !== null && "ok" in value
      ? Reflect.get(value, "result")
      : value;
  return typeof envelope === "object" &&
    envelope !== null &&
    "command" in envelope &&
    "result" in envelope
    ? Reflect.get(envelope, "result")
    : envelope;
};

/** Reads the preview piped to `--confirm-stdin`; its confirmation checks the fields. */
export const readPipedPreview = (
  context: OutputContext,
): Effect.Effect<object, CliArgumentError> =>
  Effect.gen(function* () {
    const stdin = context.io.stdin;
    if (stdin === undefined)
      return yield* new CliArgumentError("Standard input is unavailable.");
    const text = yield* stdin(PIPED_PREVIEW);
    const preview = unwrapPreview(yield* decodeJsonText(text, invalidPreview));
    return typeof preview === "object" && preview !== null
      ? preview
      : yield* invalidPreview();
  });

/**
 * Reads a two-phase leaf's standard input once, before the leaf runs, so a
 * route sees the ID it names: the input as JSON (a piped preview unwrapped)
 * and the command, whose stdin serves that input again. A failed read fails
 * the leaf's own read, which reports it as before.
 */
export const peekStdin = <TContext extends OutputContext>(
  context: TContext,
): Effect.Effect<{
  readonly context: TContext;
  readonly input: unknown;
}> =>
  Effect.gen(function* () {
    const { io } = context;
    if (io.stdin === undefined) return { context, input: undefined };
    const read = yield* Effect.exit(io.stdin(PIPED_PREVIEW));
    if (Exit.isFailure(read)) {
      if (Cause.hasInterruptsOnly(read.cause)) return yield* Effect.interrupt;
      const { cause } = read;
      return {
        context: {
          ...context,
          io: { ...io, stdin: () => Effect.failCause(cause) },
        },
        input: undefined,
      };
    }
    const input = yield* Effect.orElseSucceed(
      decodeJsonText(read.value, invalidPreview),
      () => ({}),
    );
    return {
      context: { ...context, io: { ...io, stdin: replayStdin(read.value) } },
      input: unwrapPreview(input),
    };
  });

/** What a confirmation takes from a preview, checked by its parameters' schema. */
export const confirmParameters = <TParameters>(
  schema: {
    readonly safeParse: (
      input: unknown,
    ) =>
      | { readonly data: TParameters; readonly success: true }
      | { readonly success: false };
  },
  preview: object,
  previewOnly: readonly string[] = [],
): Effect.Effect<TParameters, CliArgumentError> => {
  const parsed = schema.safeParse(confirmationOf(preview, previewOnly));
  return parsed.success
    ? Effect.succeed(parsed.data)
    : Effect.fail(invalidPreview());
};

/** The fields `confirmationOf` drops from every preview. */
export const ALWAYS_DROPPED: readonly string[] = [
  "actorId",
  "expiresAt",
  "issuedAt",
  "method",
];

/** A preview's fields without its preview-side ones: what its confirm takes. */
export const confirmationOf = (
  preview: object,
  previewOnly: readonly string[] = [],
): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(preview).filter(
      ([key]) => ![...ALWAYS_DROPPED, ...previewOnly].includes(key),
    ),
  );

/** Asks the person at the terminal; `y` or `yes` confirms, any other answer declines. */
export const askToConfirm = (
  context: OutputContext,
  question: string,
): Effect.Effect<boolean> => {
  const prompt = context.io.prompt;
  if (prompt === undefined) return Effect.succeed(false);
  return Effect.map(prompt(`${question} [y/N] `), (answer) =>
    ["y", "yes"].includes((answer ?? "").toLowerCase()),
  );
};

/** Exit code of a confirmation the person declined: nothing changed. */
export const EXIT_CANCELLED = 1;

/** What one two-phase leaf runs: its Node calls, what it prints and asks. */
export type TwoPhaseSpec<TPreview extends object, TConfirm, TRequirements> = {
  /** Takes a preview this run made, or one piped back to `--confirm-stdin`. */
  readonly confirm: (
    preview: object,
  ) => Effect.Effect<CliNodeResult<TConfirm>, CliArgumentError, TRequirements>;
  readonly context: OutputContext;
  readonly mode: TwoPhaseMode;
  readonly preview: () => Effect.Effect<
    CliNodeResult<TPreview>,
    CliArgumentError,
    TRequirements
  >;
  /** What a person reads and answers at a terminal; without it a prompt confirms nothing. */
  readonly prompt?: {
    readonly describe: (preview: TPreview) => string;
    readonly question: string;
  };
  readonly writeConfirm: (result: CliNodeResult<TConfirm>) => number;
  readonly writePreview: (result: CliNodeResult<TPreview>) => number;
};

/** Shows the preview to the person at the terminal; false when they decline. */
const personConfirms = (
  context: OutputContext,
  description: string,
  question: string,
): Effect.Effect<boolean> =>
  Effect.gen(function* () {
    context.io.stderr(description);
    if (yield* askToConfirm(context, question)) return true;
    context.io.stderr("Cancelled; nothing changed.\n");
    return false;
  });

/**
 * Runs one two-phase leaf: the Node's preview, then its confirmation as the
 * mode allows. `describe` is the preview a person reads before the prompt.
 */
export const runTwoPhase = <TPreview extends object, TConfirm, TRequirements>(
  spec: TwoPhaseSpec<TPreview, TConfirm, TRequirements>,
): Effect.Effect<number, CliArgumentError, TRequirements> =>
  Effect.gen(function* () {
    const { context, mode } = spec;
    if (mode === "confirm-stdin") {
      const piped = yield* readPipedPreview(context);
      return spec.writeConfirm(yield* spec.confirm(piped));
    }
    const { confirm, prompt, writeConfirm, writePreview } = spec;
    const previewed = yield* spec.preview();
    if (mode === "dry-run" || !previewed.ok) return writePreview(previewed);
    if (
      mode === "prompt" &&
      (prompt === undefined ||
        !(yield* personConfirms(
          context,
          prompt.describe(previewed.value),
          prompt.question,
        )))
    )
      return EXIT_CANCELLED;
    return writeConfirm(yield* confirm(previewed.value));
  });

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
