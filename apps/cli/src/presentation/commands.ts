import {
  presentationDirectoryParametersSchema,
  presentationProjectListParametersSchema,
  presentationSessionListParametersSchema,
  protocolErrorSchema,
} from "@maiaos/sdk";
import { Effect } from "effect";

import {
  CliArgumentError,
  type CommandContext,
  type CommandEffect,
  decodeJsonText,
  parseOptions,
  recoverStdin,
  reportError,
  requireNoArguments,
  requirePositionals,
  writeSuccess,
} from "../command-line/index.js";
import type { CliNodeEffect, CliNodeResult } from "../local-node/index.js";

import {
  formatPresentationResult,
  type PresentationResult,
} from "./output/index.js";

const invalidInput = () => new CliArgumentError("Invalid presentation input.");
const readPresentationOptions = (tokens: readonly string[]) => {
  const value = parseOptions(tokens, new Set(), new Set(["--input-stdin"]));
  requirePositionals(value.positionals, 0);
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
    context,
    formatPresentationResult,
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
    const text = yield* recoverStdin(
      stdin({ label: "presentation input", maxBytes: 8192, maxChunks: 32 }),
      invalidInput,
    );
    return yield* decodeJsonText(text, invalidInput);
  });

const invoke = <TParameters, TResult extends PresentationResult>(
  operation: ((parameters: TParameters) => CliNodeEffect<TResult>) | undefined,
  parameters: TParameters,
  context: CommandContext,
) =>
  Effect.gen(function* () {
    if (operation === undefined)
      return yield* Effect.fail(new Error("Missing presentation client."));
    const response = yield* Effect.suspend(() => operation(parameters)).pipe(
      Effect.catchDefect(() =>
        Effect.fail(new Error("Presentation request failed.")),
      ),
    );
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
    readonly operation?: (parameters: TParameters) => CliNodeEffect<TResult>;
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
            : "Presentation command failed.",
        retryable: false,
      },
      context,
    ),
  );

/** `maia presentation catalog show`. */
export const runCatalogShow = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  catalog(tokens, context).pipe(Effect.catch(reportFailure(context)));

/** `maia presentation workspace-directory show --input-stdin`. */
export const runWorkspaceDirectoryShow = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  readPage(tokens, context, {
    operation: context.dependencies.showWorkspaceDirectory,
    schema: presentationDirectoryParametersSchema,
  }).pipe(Effect.catch(reportFailure(context)));

/** `maia presentation project-list show --input-stdin`. */
export const runProjectListShow = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  readPage(tokens, context, {
    operation: context.dependencies.showProjectList,
    schema: presentationProjectListParametersSchema,
  }).pipe(Effect.catch(reportFailure(context)));

/** `maia presentation session-list show --input-stdin`. */
export const runSessionListShow = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  readPage(tokens, context, {
    operation: context.dependencies.showSessionList,
    schema: presentationSessionListParametersSchema,
  }).pipe(Effect.catch(reportFailure(context)));
