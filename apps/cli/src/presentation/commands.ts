import {
  presentationDirectoryParametersSchema,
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
const readDirectoryOptions = (tokens: readonly string[]) => {
  const value = parseOptions(tokens, new Set(), new Set(["--input-stdin"]));
  requirePositionals(
    value.positionals,
    0,
    "maia presentation directory --input-stdin",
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
const readDirectoryInput = (
  tokens: readonly string[],
  context: CommandContext,
) =>
  Effect.gen(function* () {
    const parsed = yield* Effect.try({
      catch: invalidInput,
      try: () => readDirectoryOptions(tokens),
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
      try: () =>
        presentationDirectoryParametersSchema.parse(
          JSON.parse(text) as unknown,
        ),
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

const commandProgram = (tokens: readonly string[], context: CommandContext) =>
  Effect.gen(function* () {
    const [action, ...rest] = tokens;
    if (action === "catalog") {
      yield* Effect.try({
        catch: invalidInput,
        try: () => {
          requireNoArguments(rest, "Presentation catalog");
        },
      });
      return yield* invoke(
        context.dependencies.showPresentationCatalog,
        {},
        context,
      );
    }
    if (action === "directory") {
      const parameters = yield* readDirectoryInput(rest, context);
      return yield* invoke(
        context.dependencies.showWorkspaceDirectory,
        parameters,
        context,
      );
    }
    return yield* Effect.fail(
      new CliArgumentError(
        "Usage: maia presentation <catalog|directory --input-stdin>",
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
