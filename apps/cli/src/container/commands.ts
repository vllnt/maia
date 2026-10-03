import {
  containerCreateConfirmParametersSchema,
  containerCreatePreviewParametersSchema,
  containerIndexListParametersSchema,
  containerListParametersSchema,
  containerRenameConfirmParametersSchema,
  containerRenamePreviewParametersSchema,
  containerShowParametersSchema,
  protocolErrorSchema,
} from "@maiaos/sdk";
import { Effect } from "effect";

import {
  CliArgumentError,
  type CliServices,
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

import { type ContainerResult, formatContainerResult } from "./output/index.js";

type Parser<T> = { readonly parse: (input: unknown) => T };

const invalidInput = () =>
  new CliArgumentError("Invalid container operation input.");

const readPage = (action: "list" | "show", tokens: readonly string[]) => {
  const parsed = parseOptions(tokens, new Set(["--after", "--limit"]));
  requirePositionals(parsed.positionals, action === "list" ? 0 : 1);
  const afterCursor = parsed.options.get("--after");
  return {
    ...(afterCursor === undefined ? {} : { afterCursor }),
    ...(action === "show" ? { containerId: parsed.positionals[0] } : {}),
    limit: readPageSize(parsed.options.get("--limit")),
  };
};

/** An index page counts rows (a Project, or a Workspace with none), up to 500. */
const readIndexPage = (tokens: readonly string[]) => {
  const parsed = parseOptions(tokens, new Set(["--after", "--limit"]));
  requirePositionals(parsed.positionals, 0);
  const afterCursor = parsed.options.get("--after");
  const limit = parsed.options.get("--limit");
  if (limit !== undefined && !/^(?:[1-9]\d{0,1}|[1-4]\d{2}|500)$/u.test(limit))
    throw new CliArgumentError(
      "Option '--limit' must be an integer from 1 to 500.",
    );
  return {
    ...(afterCursor === undefined ? {} : { afterCursor }),
    limit: limit === undefined ? readPageSize(limit) : Number(limit),
  };
};

type Operation<TParameters, TResult extends ContainerResult> = {
  readonly input: Effect.Effect<unknown, CliArgumentError>;

  readonly operation?: (parameters: TParameters) => CliNodeEffect<TResult>;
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
      { ...error, message: "Container operation failed." },
      {
        ...context,
        ...(response.recovery === undefined
          ? recoveryFor(error.code, parameters)
          : { recovery: response.recovery }),
      },
    );
  }
  const value = response.value;
  writeSuccess(
    { command: value.method, result: value },
    context,
    formatContainerResult,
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
    const response = yield* Effect.suspend(() => operation(parameters)).pipe(
      Effect.catchDefect(() =>
        Effect.fail(new Error("Container request failed.")),
      ),
    );
    return yield* Effect.try({
      catch: () => new Error("Invalid container result."),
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
            : "Container command failed.",
        retryable: false,
      },
      context,
    ),
  );

const leaf =
  (
    program: (
      tokens: readonly string[],
      context: CommandContext,
    ) => Effect.Effect<number, unknown, CliServices>,
  ) =>
  (tokens: readonly string[], context: CommandContext): CommandEffect =>
    Effect.suspend(() => program(tokens, context)).pipe(
      Effect.catch(reportFailure(context)),
    );

/** `maia container list`. */
export const runContainerList = leaf((tokens, context) =>
  invoke(
    {
      input: Effect.succeed(readPage("list", tokens)),
      operation: context.dependencies.listContainers,
      parameters: containerListParametersSchema,
    },
    context,
  ),
);

/** `maia container show <container-id>`. */
export const runContainerShow = leaf((tokens, context) =>
  invoke(
    {
      input: Effect.succeed(readPage("show", tokens)),
      operation: context.dependencies.showContainer,
      parameters: containerShowParametersSchema,
    },
    context,
  ),
);

/** `maia container index list`: every container with its Projects, by pages of rows. */
export const runContainerIndexList = leaf((tokens, context) =>
  invoke(
    {
      input: Effect.sync(() => readIndexPage(tokens)),
      operation: context.dependencies.listContainerIndex,
      parameters: containerIndexListParametersSchema,
    },
    context,
  ),
);

/** `maia container create`: a new container after a preview. */
export const runContainerCreate = leaf((tokens, context) =>
  runInputTwoPhase({
    confirm: context.dependencies.confirmContainerCreate,
    confirmSchema: containerCreateConfirmParametersSchema,
    context,
    label: "container input",
    preview: context.dependencies.previewContainerCreate,
    previewOnly: ["containerId"],
    previewSchema: containerCreatePreviewParametersSchema,
    tokens,
    write: (result) => writeResponse(result, undefined, context),
  }),
);

/** `maia container rename`: a new name after a preview. */
export const runContainerRename = leaf((tokens, context) =>
  runInputTwoPhase({
    confirm: context.dependencies.confirmContainerRename,
    confirmSchema: containerRenameConfirmParametersSchema,
    context,
    label: "container input",
    preview: context.dependencies.previewContainerRename,
    previewSchema: containerRenamePreviewParametersSchema,
    tokens,
    write: (result) => writeResponse(result, undefined, context),
  }),
);
