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
  parseOptions,
  readPageSize,
  requirePositionals,
} from "../command-line/arguments.js";
import type { CommandContext } from "../command-line/context.js";
import { reportError, writeSuccess } from "../command-line/output.js";
import type { CliNodeResult } from "../local-node/client.js";

import type { HoldResult } from "./output/index.js";

type Parser<T> = { readonly parse: (input: unknown) => T };

const MUTATION_USAGE =
  "maia hold <place-preview|place-confirm|release-preview|release-confirm> --input-stdin";

const invalidInput = () =>
  new CliArgumentError("Invalid hold operation input.");

const readInput = (tokens: readonly string[], context: CommandContext) => {
  const parsed = parseOptions(tokens, new Set(), new Set(["--input-stdin"]));
  requirePositionals(parsed.positionals, 0, MUTATION_USAGE);
  const stdin = context.io.stdin;
  if (!parsed.flags.has("--input-stdin") || stdin === undefined)
    throw invalidInput();
  return Effect.tryPromise({
    catch: invalidInput,
    try: () => stdin({ label: "hold input", maxBytes: 8192, maxChunks: 32 }),
  }).pipe(
    Effect.flatMap((text) =>
      Effect.try({
        catch: invalidInput,
        try: (): unknown => JSON.parse(text),
      }),
    ),
  );
};

const readList = (tokens: readonly string[]) => {
  const parsed = parseOptions(
    tokens,
    new Set(["--after", "--limit", "--state"]),
  );
  requirePositionals(
    parsed.positionals,
    0,
    "maia hold list [--state <active|released>] [--limit <1..100>] [--after <cursor>]",
  );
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
  readonly operation?: (
    parameters: TParameters,
  ) => Promise<CliNodeResult<TResult>>;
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
      ...recoveryFor(error.code, parameters),
    });
  }
  writeSuccess(
    { command: response.value.method, result: response.value },
    context.json,
    context.io,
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
    const response = yield* Effect.tryPromise({
      catch: () => new Error("Hold request failed."),
      try: () => operation(parameters),
    });
    return yield* Effect.try({
      catch: () => new Error("Invalid hold result."),
      try: () => writeResponse(response, parameters, context),
    });
  });

const placeProgram = (
  action: "place-confirm" | "place-preview",
  tokens: readonly string[],
  context: CommandContext,
) =>
  action === "place-preview"
    ? invoke(
        {
          input: readInput(tokens, context),
          operation: context.dependencies.previewHoldPlace,
          parameters: holdPlacePreviewParametersSchema,
        },
        context,
      )
    : invoke(
        {
          input: readInput(tokens, context),
          operation: context.dependencies.confirmHoldPlace,
          parameters: holdPlaceConfirmParametersSchema,
        },
        context,
      );

const releaseProgram = (
  action: "release-confirm" | "release-preview",
  tokens: readonly string[],
  context: CommandContext,
) =>
  action === "release-preview"
    ? invoke(
        {
          input: readInput(tokens, context),
          operation: context.dependencies.previewHoldRelease,
          parameters: holdReleasePreviewParametersSchema,
        },
        context,
      )
    : invoke(
        {
          input: readInput(tokens, context),
          operation: context.dependencies.confirmHoldRelease,
          parameters: holdReleaseConfirmParametersSchema,
        },
        context,
      );

const commandProgram = (tokens: readonly string[], context: CommandContext) => {
  const [action, ...rest] = tokens;
  if (action === "list")
    return invoke(
      {
        input: Effect.succeed(readList(rest)),
        operation: context.dependencies.listHolds,
        parameters: holdListParametersSchema,
      },
      context,
    );
  if (action === "place-preview" || action === "place-confirm")
    return placeProgram(action, rest, context);
  if (action === "release-preview" || action === "release-confirm")
    return releaseProgram(action, rest, context);
  throw new CliArgumentError(
    "Usage: maia hold <list|place-preview|place-confirm|release-preview|release-confirm>",
  );
};

export const runHoldCommand = (
  tokens: readonly string[],
  context: CommandContext,
): Promise<number> =>
  Effect.runPromise(
    commandProgram(tokens, context).pipe(
      Effect.catch((error) =>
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
        ),
      ),
    ),
  );
