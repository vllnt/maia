import { protocolErrorSchema } from "@maiaos/sdk";
import { Cause, Effect } from "effect";

import {
  CliArgumentError,
  type CliServices,
  type CommandContext,
  type CommandEffect,
  reportError,
  writeSuccess,
} from "../../command-line/index.js";
import {
  type CliNodeEffect,
  type CliNodeResult,
  fillCommandIdentifier,
} from "../../local-node/index.js";
import {
  type ConnectionResult,
  formatConnectionResult,
  redactConnectionResult,
} from "../output/index.js";

import { ConnectionNodeError } from "./resolve.js";

/** The usage error of a connection input; a `CliArgumentError` keeps its own words. */
export const invalidInput = (error?: unknown) =>
  error instanceof CliArgumentError
    ? error
    : new CliArgumentError(
        "Invalid connection input. Use 'maia help connection' for usage.",
      );
type Operation<TParameters, TResult extends ConnectionResult> = {
  readonly input: () => unknown;
  readonly operation?: (parameters: TParameters) => CliNodeEffect<TResult>;
  readonly parameters: { readonly parse: (input: unknown) => TParameters };
  /** The next step after an unknown outcome, named with the command's ID. */
  readonly retry?: (commandId: string) => string;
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
      "Connection response unavailable. Reconcile the original command before retrying a mutation.",
    retryable: false,
  },
  ok: false,
  ...recoveryFor(parameters),
});

const request = <TParameters, TResult extends ConnectionResult>(
  spec: Operation<TParameters, TResult>,
) =>
  Effect.gen(function* () {
    const parsed = yield* Effect.try({ catch: invalidInput, try: spec.input });
    const filled = yield* fillCommandIdentifier(parsed);
    const parameters = yield* Effect.try({
      catch: invalidInput,
      try: () => spec.parameters.parse(filled),
    });
    const operation = spec.operation;
    if (operation === undefined)
      return yield* Effect.fail(new Error("Missing connection client."));
    const response = yield* operation(parameters).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.succeed(boundaryFailure(parameters)),
      ),
    );
    return { parameters, response };
  });
/** An unknown outcome's recovery: the one the client gives, else the command's own ID. */
const unknownOutcome = (
  response: Extract<CliNodeResult<ConnectionResult>, { ok: false }>,
  parameters: unknown,
  retry?: (commandId: string) => string,
) => {
  const { recovery } =
    response.recovery === undefined
      ? recoveryFor(parameters)
      : { recovery: response.recovery };
  return recovery === undefined
    ? {}
    : {
        recovery,
        ...(retry === undefined ? {} : { hint: retry(recovery.commandId) }),
      };
};
const writeResponse = (
  {
    parameters,
    response,
  }: {
    readonly parameters: unknown;
    readonly response: CliNodeResult<ConnectionResult>;
  },
  context: CommandContext,
  retry?: (commandId: string) => string,
): number => {
  if (!response.ok) {
    const error = protocolErrorSchema.parse(response.error);
    return reportError(error, {
      ...context,
      ...(error.code === "outcome_unknown"
        ? unknownOutcome(response, parameters, retry)
        : {}),
    });
  }
  writeSuccess(
    {
      command: response.value.method,
      result: redactConnectionResult(response.value),
    },
    context,
    formatConnectionResult,
  );
  return 0;
};
/** Parses, sends and writes one connection operation; its retry names the next step after an unknown outcome. */
export const invoke = <TParameters, TResult extends ConnectionResult>(
  spec: Operation<TParameters, TResult>,
  context: CommandContext,
) =>
  request(spec).pipe(
    Effect.map((answered) => writeResponse(answered, context, spec.retry)),
  );

const reportFailure = (error: unknown, context: CommandContext): number => {
  if (error instanceof ConnectionNodeError)
    return reportError(error.error, context);
  return reportError(
    {
      code:
        error instanceof CliArgumentError
          ? "invalid_argument"
          : "internal_error",
      message:
        error instanceof CliArgumentError
          ? error.message
          : "Connection command failed.",
      retryable: false,
    },
    context,
  );
};

/** A connection leaf: it reports its failures and never throws them. */
export const leaf =
  (
    program: (
      tokens: readonly string[],
      context: CommandContext,
    ) => Effect.Effect<number, unknown, CliServices>,
  ) =>
  (tokens: readonly string[], context: CommandContext): CommandEffect =>
    Effect.suspend(() => program(tokens, context)).pipe(
      Effect.catch((error) => Effect.sync(() => reportFailure(error, context))),
    );
