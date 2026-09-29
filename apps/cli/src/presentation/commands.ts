import {
  presentationDirectoryParametersSchema,
  presentationProjectListParametersSchema,
  presentationSessionListParametersSchema,
  protocolErrorSchema,
} from "@maiaos/sdk";
import { Effect } from "effect";

import {
  CliArgumentError,
  parseOptions,
  requireNoArguments,
  requirePositionals,
} from "../command-line/arguments.js";
import type { CommandContext } from "../command-line/context.js";
import { reportError, writeSuccess } from "../command-line/output.js";
import type { CliNodeResult } from "../local-node/client.js";

import type { PresentationResult } from "./output/index.js";

const invalidInput = () => new CliArgumentError("Invalid presentation input.");
const readPresentationOptions = (tokens: readonly string[]) => {
  const value = parseOptions(tokens, new Set(), new Set(["--input-stdin"]));
  requirePositionals(
    value.positionals,
    0,
    "maia presentation <directory|projects|sessions> --input-stdin",
  );
  return value;
};
const writeResponse = (
  response: CliNodeResult<PresentationResult>,
  context: CommandContext,
) => {
  if (!response.ok) {
    const error = protocolErrorSchema.parse(response.error);
    return reportError(
      {
        code: error.code,
        message: "Presentation operation failed.",
        retryable: error.retryable,
      },
      context,
    );
  }
  writeSuccess(
    { command: response.value.method, result: response.value },
    context.json,
    context.io,
  );
  return 0;
};
const readPresentationInput = (
  tokens: readonly string[],
  context: CommandContext,
) =>
  Effect.gen(function* () {
    const parsed = yield* Effect.try({
      catch: invalidInput,
      try: () => readPresentationOptions(tokens),
    });
    const stdin = context.io.stdin;
    if (!parsed.flags.has("--input-stdin") || stdin === undefined)
      return yield* Effect.fail(invalidInput());
    const text = yield* Effect.tryPromise({
      catch: invalidInput,
      try: () =>
        stdin({ label: "presentation input", maxBytes: 8192, maxChunks: 32 }),
    });
    return yield* Effect.try({
      catch: invalidInput,
      try: () => JSON.parse(text) as unknown,
    });
  });

const invoke = <TParameters, TResult extends PresentationResult>(
  operation:
    ((parameters: TParameters) => Promise<CliNodeResult<TResult>>) | undefined,
  parameters: TParameters,
  context: CommandContext,
) =>
  Effect.gen(function* () {
    if (operation === undefined)
      return yield* Effect.fail(new Error("Missing presentation client."));
    const response = yield* Effect.tryPromise({
      catch: () => new Error("Presentation request failed."),
      try: () => operation(parameters),
    });
    return yield* Effect.try({
      catch: () => new Error("Invalid presentation result."),
      try: () => writeResponse(response, context),
    });
  });

const catalog = (tokens: readonly string[], context: CommandContext) =>
  Effect.gen(function* () {
    yield* Effect.try({
      catch: invalidInput,
      try: () => {
        requireNoArguments(tokens, "Presentation catalog");
      },
    });
    return yield* invoke(
      context.dependencies.showPresentationCatalog,
      {},
      context,
    );
  });
const readPage = <TParameters, TResult extends PresentationResult>(
  tokens: readonly string[],
  context: CommandContext,
  {
    operation,
    schema,
  }: {
    readonly operation?: (
      parameters: TParameters,
    ) => Promise<CliNodeResult<TResult>>;
    readonly schema: { readonly parse: (input: unknown) => TParameters };
  },
) =>
  Effect.gen(function* () {
    const input = yield* readPresentationInput(tokens, context);
    const parameters = yield* Effect.try({
      catch: invalidInput,
      try: () => schema.parse(input),
    });
    return yield* invoke(operation, parameters, context);
  });
const commandProgram = (tokens: readonly string[], context: CommandContext) =>
  Effect.gen(function* () {
    const [action, ...rest] = tokens;
    if (action === "catalog") return yield* catalog(rest, context);
    if (action === "directory")
      return yield* readPage(rest, context, {
        operation: context.dependencies.showWorkspaceDirectory,
        schema: presentationDirectoryParametersSchema,
      });
    if (action === "projects")
      return yield* readPage(rest, context, {
        operation: context.dependencies.showProjectList,
        schema: presentationProjectListParametersSchema,
      });
    if (action === "sessions")
      return yield* readPage(rest, context, {
        operation: context.dependencies.showSessionList,
        schema: presentationSessionListParametersSchema,
      });
    return yield* Effect.fail(
      new CliArgumentError(
        "Usage: maia presentation <catalog|directory --input-stdin|projects --input-stdin|sessions --input-stdin>",
      ),
    );
  });

export const runPresentationCommand = (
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
                  : "Presentation command failed.",
              retryable: false,
            },
            context,
          ),
        ),
      ),
    ),
  );
