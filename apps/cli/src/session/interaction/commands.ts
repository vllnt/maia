import {
  interactionCancelParametersSchema,
  interactionCreateParametersSchema,
  interactionListParametersSchema,
  interactionRespondParametersSchema,
  interactionShowParametersSchema,
  protocolErrorSchema,
} from "@maiaos/sdk";
import { Cause, Effect } from "effect";

import {
  CliArgumentError,
  type CommandContext,
  type CommandEffect,
  reportError,
  writeSuccess,
} from "../../command-line/index.js";
import type { CliNodeEffect, CliNodeResult } from "../../local-node/index.js";

import {
  invalidInteractionInput,
  readInteractionInput,
  readInteractionList,
  readInteractionShow,
} from "./input.js";
import {
  formatInteractionResult,
  type InteractionResult,
} from "./output/index.js";

type Input = Effect.Effect<unknown, CliArgumentError>;
type Operation<TParameters, TResult extends InteractionResult> = {
  readonly input: Input;
  readonly operation?: (parameters: TParameters) => CliNodeEffect<TResult>;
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
    context,
    formatInteractionResult,
  );
  return 0;
};
/** The Node's answer; a failure or defect of the call is a boundary failure. */
const callNode = <TParameters, TResult extends InteractionResult>(
  operation: (parameters: TParameters) => CliNodeEffect<TResult>,
  parameters: TParameters,
): CliNodeEffect<TResult> =>
  operation(parameters).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.succeed(boundaryFailure(parameters)),
    ),
  );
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
    const response = yield* callNode(operation, parameters);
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
const recover = (context: CommandContext) => (error: unknown) =>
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
  );

const mutation =
  (action: keyof typeof mutations) =>
  (tokens: readonly string[], context: CommandContext): CommandEffect =>
    mutations[action](readInteractionInput(tokens, context), context).pipe(
      Effect.catch(recover(context)),
    );

/** `maia session interaction create --input-stdin`. */
export const runInteractionCreate = mutation("create");
/** `maia session interaction respond --input-stdin`. */
export const runInteractionRespond = mutation("respond");
/** `maia session interaction cancel --input-stdin`. */
export const runInteractionCancel = mutation("cancel");

/** `maia session interaction list --session <session-id> --project <project-id>`. */
export const runInteractionList = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  invoke(
    {
      input: Effect.try({
        catch: invalidInteractionInput,
        try: () => readInteractionList(tokens),
      }),
      operation: context.dependencies.listInteractions,
      parameters: interactionListParametersSchema,
    },
    context,
  ).pipe(Effect.catch(recover(context)));

/** `maia session interaction show <interaction-id>`. */
export const runInteractionShow = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  invoke(
    {
      input: Effect.try({
        catch: invalidInteractionInput,
        try: () => readInteractionShow(tokens),
      }),
      operation: context.dependencies.showInteraction,
      parameters: interactionShowParametersSchema,
    },
    context,
  ).pipe(Effect.catch(recover(context)));
