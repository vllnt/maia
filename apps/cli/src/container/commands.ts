import {
  containerCreateConfirmParametersSchema,
  containerCreatePreviewParametersSchema,
  containerListParametersSchema,
  containerRenameConfirmParametersSchema,
  containerRenamePreviewParametersSchema,
  containerShowParametersSchema,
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

import type { ContainerResult } from "./output/index.js";

type Parser<T> = { readonly parse: (input: unknown) => T };

const invalidInput = () =>
  new CliArgumentError("Invalid container operation input.");

const readInput = (tokens: readonly string[], context: CommandContext) => {
  const parsed = parseOptions(tokens, new Set(), new Set(["--input-stdin"]));
  requirePositionals(
    parsed.positionals,
    0,
    "maia container <create-preview|create-confirm|rename-preview|rename-confirm> --input-stdin",
  );
  const stdin = context.io.stdin;
  if (!parsed.flags.has("--input-stdin") || stdin === undefined)
    throw invalidInput();
  return Effect.tryPromise({
    catch: invalidInput,
    try: () =>
      stdin({ label: "container input", maxBytes: 8192, maxChunks: 32 }),
  }).pipe(
    Effect.flatMap((text) =>
      Effect.try({
        catch: invalidInput,
        try: () => JSON.parse(text) as unknown,
      }),
    ),
  );
};

const readPage = (action: "list" | "show", tokens: readonly string[]) => {
  const parsed = parseOptions(tokens, new Set(["--after", "--limit"]));
  requirePositionals(
    parsed.positionals,
    action === "list" ? 0 : 1,
    `maia container ${action}${action === "show" ? " <container-id>" : ""}`,
  );
  const afterCursor = parsed.options.get("--after");
  return {
    ...(afterCursor === undefined ? {} : { afterCursor }),
    ...(action === "show" ? { containerId: parsed.positionals[0] } : {}),
    limit: readPageSize(parsed.options.get("--limit")),
  };
};

type Operation<TParameters, TResult extends ContainerResult> = {
  readonly input: Effect.Effect<unknown, CliArgumentError>;

  readonly operation?: (
    parameters: TParameters,
  ) => Promise<CliNodeResult<TResult>>;
  readonly parameters: Parser<TParameters>;
};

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
  response: CliNodeResult<ContainerResult>,
  parameters: unknown,
  context: CommandContext,
) => {
  if (!response.ok) {
    const error = protocolErrorSchema.parse(response.error);
    // Never reflect server diagnostics or input/proof material into CLI errors.
    return reportError(
      {
        code: error.code,
        message: "Container operation failed.",
        retryable: error.retryable,
      },
      { ...context, ...recoveryFor(error.code, parameters) },
    );
  }
  const value = response.value;
  writeSuccess(
    { command: value.method, result: value },
    context.json,
    context.io,
  );
  return 0;
};

const invoke = <TParameters, TResult extends ContainerResult>(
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
      return yield* Effect.fail(new Error("Missing container client."));
    const response = yield* Effect.tryPromise({
      catch: () => new Error("Container request failed."),
      try: () => operation(parameters),
    });
    return yield* Effect.try({
      catch: () => new Error("Invalid container result."),
      try: () => writeResponse(response, parameters, context),
    });
  });

// eslint-disable-next-line max-lines-per-function -- Six explicit routes bind each public SDK input schema without operation inference.
const commandProgram = (tokens: readonly string[], context: CommandContext) => {
  const [action, ...rest] = tokens;
  const dependencies = context.dependencies;
  if (action === "list")
    return invoke(
      {
        input: Effect.succeed(readPage(action, rest)),
        operation: dependencies.listContainers,
        parameters: containerListParametersSchema,
      },
      context,
    );
  if (action === "show")
    return invoke(
      {
        input: Effect.succeed(readPage(action, rest)),
        operation: dependencies.showContainer,
        parameters: containerShowParametersSchema,
      },
      context,
    );
  if (action === "create-preview")
    return invoke(
      {
        input: readInput(rest, context),
        operation: dependencies.previewContainerCreate,
        parameters: containerCreatePreviewParametersSchema,
      },
      context,
    );
  if (action === "create-confirm")
    return invoke(
      {
        input: readInput(rest, context),
        operation: dependencies.confirmContainerCreate,
        parameters: containerCreateConfirmParametersSchema,
      },
      context,
    );
  if (action === "rename-preview")
    return invoke(
      {
        input: readInput(rest, context),
        operation: dependencies.previewContainerRename,
        parameters: containerRenamePreviewParametersSchema,
      },
      context,
    );
  if (action === "rename-confirm")
    return invoke(
      {
        input: readInput(rest, context),
        operation: dependencies.confirmContainerRename,
        parameters: containerRenameConfirmParametersSchema,
      },
      context,
    );
  throw new CliArgumentError(
    "Usage: maia container <list|show|create-preview|create-confirm|rename-preview|rename-confirm>",
  );
};

export const runContainerCommand = (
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
                  : "Container command failed.",
              retryable: false,
            },
            context,
          ),
        ),
      ),
    ),
  );
