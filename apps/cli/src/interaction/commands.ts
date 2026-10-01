import {
  interactionCancelParametersSchema,
  interactionCreateParametersSchema,
  interactionListParametersSchema,
  interactionRespondParametersSchema,
  interactionShowParametersSchema,
  protocolErrorSchema,
} from "@maiaos/sdk";
import { Effect } from "effect";

import { CliArgumentError } from "../command-line/arguments.js";
import type { CommandContext } from "../command-line/context.js";
import { reportError, writeSuccess } from "../command-line/output.js";
import type { CliNodeResult } from "../local-node/client.js";

import {
  invalidInteractionInput,
  readInteractionInput,
  readInteractionList,
  readInteractionShow,
} from "./input.js";
import type { InteractionResult } from "./output/index.js";

type Input = Effect.Effect<unknown, CliArgumentError>;
type Operation<TParameters, TResult extends InteractionResult> = {
  readonly input: Input;
  readonly operation?: (
    parameters: TParameters,
  ) => Promise<CliNodeResult<TResult>>;
  readonly parameters: { readonly parse: (input: unknown) => TParameters };
};
const recoveryFor = (parameters: unknown) =>
  typeof parameters === "object" &&
  parameters !== null &&
  "commandId" in parameters &&
  typeof parameters.commandId === "string"
    ? { recovery: { commandId: parameters.commandId } }
    : {};
const boundaryFailure = (parameters: unknown): CliNodeResult<never> => ({
  error: {
    code:
      "recovery" in recoveryFor(parameters)
        ? "outcome_unknown"
        : "node_unavailable",
    message:
      "Interaction response unavailable. Reconcile the original command before retrying a mutation.",
    retryable: false,
  },
  ok: false,
  ...recoveryFor(parameters),
});
const writeResponse = (
  response: CliNodeResult<InteractionResult>,
  parameters: unknown,
  context: CommandContext,
) => {
  if (!response.ok) {
    const error = protocolErrorSchema.parse(response.error);
    return reportError(
      {
        code: error.code,
        message:
          "Interaction operation failed. Answers never authorize operations.",
        retryable: error.retryable,
      },
      {
        ...context,
        ...(error.code === "outcome_unknown" ? recoveryFor(parameters) : {}),
      },
    );
  }
  writeSuccess(
    { command: response.value.method, result: response.value },
    context.json,
    context.io,
  );
  return 0;
};
const invoke = <TParameters, TResult extends InteractionResult>(
  spec: Operation<TParameters, TResult>,
  context: CommandContext,
) =>
  Effect.gen(function* () {
    const input = yield* spec.input;
    const parameters = yield* Effect.try({
      catch: invalidInteractionInput,
      try: () => spec.parameters.parse(input),
    });
    const operation = spec.operation;
    if (operation === undefined)
      return yield* Effect.fail(new Error("Missing interaction client."));
    const response = yield* Effect.tryPromise({
      catch: () => new Error("Interaction request failed."),
      try: () => operation(parameters),
    }).pipe(Effect.catch(() => Effect.succeed(boundaryFailure(parameters))));
    return yield* Effect.try({
      catch: () => new Error("Invalid interaction response."),
      try: () => writeResponse(response, parameters, context),
    }).pipe(
      Effect.catch(() =>
        Effect.sync(() =>
          writeResponse(boundaryFailure(parameters), parameters, context),
        ),
      ),
    );
  });
const mutations = {
  cancel: (input: Input, context: CommandContext) =>
    invoke(
      {
        input,
        operation: context.dependencies.cancelInteraction,
        parameters: interactionCancelParametersSchema,
      },
      context,
    ),
  create: (input: Input, context: CommandContext) =>
    invoke(
      {
        input,
        operation: context.dependencies.createInteraction,
        parameters: interactionCreateParametersSchema,
      },
      context,
    ),
  respond: (input: Input, context: CommandContext) =>
    invoke(
      {
        input,
        operation: context.dependencies.respondToInteraction,
        parameters: interactionRespondParametersSchema,
      },
      context,
    ),
};
const program = (tokens: readonly string[], context: CommandContext) => {
  const [action, ...rest] = tokens;
  if (action === "create" || action === "respond" || action === "cancel")
    return mutations[action](readInteractionInput(rest, context), context);
  if (action === "list")
    return invoke(
      {
        input: Effect.try({
          catch: invalidInteractionInput,
          try: () => readInteractionList(rest),
        }),
        operation: context.dependencies.listInteractions,
        parameters: interactionListParametersSchema,
      },
      context,
    );
  if (action === "show")
    return invoke(
      {
        input: Effect.try({
          catch: invalidInteractionInput,
          try: () => readInteractionShow(rest),
        }),
        operation: context.dependencies.showInteraction,
        parameters: interactionShowParametersSchema,
      },
      context,
    );
  return Effect.fail(invalidInteractionInput());
};
export const runInteractionCommand = (
  tokens: readonly string[],
  context: CommandContext,
): Promise<number> =>
  Effect.runPromise(
    program(tokens, context).pipe(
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
                  : "Interaction command failed.",
              retryable: false,
            },
            context,
          ),
        ),
      ),
    ),
  );
