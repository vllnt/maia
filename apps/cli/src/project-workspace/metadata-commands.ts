import {
  projectCreateConfirmParametersSchema,
  projectCreatePreviewParametersSchema,
  projectRenameConfirmParametersSchema,
  projectRenamePreviewParametersSchema,
  protocolErrorSchema,
} from "@maiaos/sdk";
import { Effect } from "effect";

import {
  CliArgumentError,
  parseOptions,
  requirePositionals,
} from "../command-line/arguments.js";
import type { CommandContext } from "../command-line/context.js";
import { reportError, writeSuccess } from "../command-line/output.js";
import type { CliNodeResult } from "../local-node/client.js";

import type { ProjectMetadataResult } from "./metadata-output.js";

type Parser<T> = { readonly parse: (input: unknown) => T };
const invalidInput = () =>
  new CliArgumentError("Invalid Project operation input.");

const readInput = (tokens: readonly string[], context: CommandContext) => {
  const parsed = parseOptions(tokens, new Set(), new Set(["--input-stdin"]));
  requirePositionals(
    parsed.positionals,
    0,
    "maia project <create-preview|create-confirm|rename-preview|rename-confirm> --input-stdin",
  );
  const stdin = context.io.stdin;
  if (!parsed.flags.has("--input-stdin") || stdin === undefined)
    throw invalidInput();
  return Effect.tryPromise({
    catch: invalidInput,
    try: () => stdin({ label: "Project input", maxBytes: 8192, maxChunks: 32 }),
  }).pipe(
    Effect.flatMap((text) =>
      Effect.try({
        catch: invalidInput,
        try: () => JSON.parse(text) as unknown,
      }),
    ),
  );
};

type Operation<TParameters, TResult extends ProjectMetadataResult> = {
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
  response: CliNodeResult<ProjectMetadataResult>,
  parameters: unknown,
  context: CommandContext,
) => {
  if (!response.ok) {
    const error = protocolErrorSchema.parse(response.error);
    return reportError(
      {
        code: error.code,
        message: "Project operation failed.",
        retryable: error.retryable,
      },
      { ...context, ...recoveryFor(error.code, parameters) },
    );
  }
  writeSuccess(
    { command: response.value.method, result: response.value },
    context.json,
    context.io,
  );
  return 0;
};

const invoke = <TParameters, TResult extends ProjectMetadataResult>(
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
      return yield* Effect.fail(new Error("Missing Project client."));
    const response = yield* Effect.tryPromise({
      catch: () => new Error("Project request failed."),
      try: () => operation(parameters),
    });
    return yield* Effect.try({
      catch: () => new Error("Invalid Project result."),
      try: () => writeResponse(response, parameters, context),
    });
  });

// eslint-disable-next-line max-lines-per-function -- Four explicit routes bind the public SDK schemas without operation inference.
const commandProgram = (tokens: readonly string[], context: CommandContext) => {
  const [action, ...rest] = tokens;
  const dependencies = context.dependencies;
  if (action === "create-preview")
    return invoke(
      {
        input: readInput(rest, context),
        operation: dependencies.previewProjectCreate,
        parameters: projectCreatePreviewParametersSchema,
      },
      context,
    );
  if (action === "create-confirm")
    return invoke(
      {
        input: readInput(rest, context),
        operation: dependencies.confirmProjectCreate,
        parameters: projectCreateConfirmParametersSchema,
      },
      context,
    );
  if (action === "rename-preview")
    return invoke(
      {
        input: readInput(rest, context),
        operation: dependencies.previewProjectRename,
        parameters: projectRenamePreviewParametersSchema,
      },
      context,
    );
  if (action === "rename-confirm")
    return invoke(
      {
        input: readInput(rest, context),
        operation: dependencies.confirmProjectRename,
        parameters: projectRenameConfirmParametersSchema,
      },
      context,
    );
  throw new CliArgumentError(
    "Usage: maia project <create-preview|create-confirm|rename-preview|rename-confirm> --input-stdin",
  );
};

export const runProjectMetadataCommand = (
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
                  : "Project command failed.",
              retryable: false,
            },
            context,
          ),
        ),
      ),
    ),
  );
