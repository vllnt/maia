import {
  holdListParametersSchema,
  holdPlaceConfirmParametersSchema,
  holdPlacePreviewParametersSchema,
  holdReleaseConfirmParametersSchema,
  holdReleasePreviewParametersSchema,
  protocolErrorSchema,
} from "@maiaos/sdk";
import { Effect } from "effect";

import {
  CliArgumentError,
  type CommandContext,
  type CommandEffect,
  parseOptions,
  readPageSize,
  reportError,
  requirePositionals,
  runInputTwoPhase,
  writeSuccess,
} from "../command-line/index.js";
import type { CliNodeEffect, CliNodeResult } from "../local-node/index.js";

import { formatHoldResult, type HoldResult } from "./output/index.js";

type Parser<T> = { readonly parse: (input: unknown) => T };

const invalidInput = () =>
  new CliArgumentError("Invalid hold operation input.");

const readList = (tokens: readonly string[]) => {
  const parsed = parseOptions(
    tokens,
    new Set(["--after", "--limit", "--state"]),
  );
  requirePositionals(parsed.positionals, 0);
  const afterCursor = parsed.options.get("--after");
  const state = parsed.options.get("--state");
  if (state !== undefined && state !== "active" && state !== "released")
    throw new CliArgumentError(
      "Option '--state' must be 'active' or 'released'.",
    );
  return {
    ...(afterCursor === undefined ? {} : { afterCursor }),
    limit: readPageSize(parsed.options.get("--limit")),
    ...(state === undefined ? {} : { state }),
  };
};

type Operation<TParameters, TResult extends HoldResult> = {
  readonly input: Effect.Effect<unknown, CliArgumentError>;
  readonly operation?: (parameters: TParameters) => CliNodeEffect<TResult>;
  readonly parameters: Parser<TParameters>;
};

/** An unverified confirmation reports its exact command ID for reconciliation. */
const recoveryFor = (code: string, parameters: unknown) =>
  code === "outcome_unknown" &&
  typeof parameters === "object" &&
  parameters !== null &&
  "commandId" in parameters &&
  "proof" in parameters &&
  typeof parameters.commandId === "string"
    ? { recovery: { commandId: parameters.commandId } }
    : {};

const writeResponse = (
  response: CliNodeResult<HoldResult>,
  parameters: unknown,
  context: CommandContext,
) => {
  if (!response.ok) {
    const error = protocolErrorSchema.parse(response.error);
    return reportError(error, {
      ...context,
      ...(response.recovery === undefined
        ? recoveryFor(error.code, parameters)
        : { recovery: response.recovery }),
    });
  }
  writeSuccess(
    { command: response.value.method, result: response.value },
    context,
    formatHoldResult,
  );
  return 0;
};

const invoke = <TParameters, TResult extends HoldResult>(
  spec: Operation<TParameters, TResult>,
  context: CommandContext,
) =>
  Effect.gen(function* () {
    const input = yield* spec.input;
    const parameters = yield* Effect.try({
      catch: invalidInput,
      try: () => spec.parameters.parse(input),
    });
    const operation = spec.operation;
    if (operation === undefined)
      return yield* Effect.fail(new Error("Missing hold client."));
    const response = yield* Effect.suspend(() => operation(parameters)).pipe(
      Effect.catchDefect(() => Effect.fail(new Error("Hold request failed."))),
    );
    return yield* Effect.try({
      catch: () => new Error("Invalid hold result."),
      try: () => writeResponse(response, parameters, context),
    });
  });

const reportFailure = (context: CommandContext) => (error: unknown) =>
  Effect.sync(() =>
    reportError(
      {
        code:
          error instanceof CliArgumentError
            ? "invalid_argument"
            : "internal_error",
        message:
          error instanceof CliArgumentError
            ? error.message
            : "Hold command failed.",
        retryable: false,
      },
      context,
    ),
  );

/** `maia hold list`. */
export const runHoldList = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.suspend(() =>
    invoke(
      {
        input: Effect.succeed(readList(tokens)),
        operation: context.dependencies.listHolds,
        parameters: holdListParametersSchema,
      },
      context,
    ),
  ).pipe(Effect.catch(reportFailure(context)));

/** `maia hold place`: a person confirms the previewed hold; it offers no `--yes`. */
export const runHoldPlace = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  runInputTwoPhase({
    confirm: context.dependencies.confirmHoldPlace,
    confirmSchema: holdPlaceConfirmParametersSchema,
    context,
    describe: (preview) =>
      formatHoldResult({ command: preview.method, result: preview }),
    label: "hold input",
    preview: context.dependencies.previewHoldPlace,
    previewOnly: ["holdId", "sessions"],
    previewSchema: holdPlacePreviewParametersSchema,
    question: "Place this hold?",
    tokens,
    write: (result) => writeResponse(result, undefined, context),
  }).pipe(Effect.catch(reportFailure(context)));

/** `maia hold release`: a person confirms the previewed release. */
export const runHoldRelease = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  runInputTwoPhase({
    confirm: context.dependencies.confirmHoldRelease,
    confirmSchema: holdReleaseConfirmParametersSchema,
    context,
    describe: (preview) =>
      formatHoldResult({ command: preview.method, result: preview }),
    label: "hold input",
    preview: context.dependencies.previewHoldRelease,
    previewOnly: ["targets"],
    previewSchema: holdReleasePreviewParametersSchema,
    question: "Release this hold?",
    tokens,
    write: (result) => writeResponse(result, undefined, context),
  }).pipe(Effect.catch(reportFailure(context)));
