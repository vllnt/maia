import {
  type Connection,
  connectionCapacitySetParametersSchema,
  connectionCreateParametersSchema,
  connectionListParametersSchema,
  connectionLoginCompleteParametersSchema,
  connectionModelsListParametersSchema,
  connectionShowParametersSchema,
  connectionStateSetParametersSchema,
  connectionUsageShowParametersSchema,
  protocolErrorSchema,
} from "@maiaos/sdk";
import { Cause, Effect } from "effect";

import {
  CliArgumentError,
  type CliServices,
  type CommandContext,
  type CommandEffect,
  recoverStdin,
  reportError,
  writeSuccess,
} from "../command-line/index.js";
import {
  type CliNodeEffect,
  type CliNodeResult,
  fillCommandIdentifier,
} from "../local-node/index.js";

import {
  readConnectionCapacity,
  readConnectionCreate,
  readConnectionList,
  readConnectionLoginComplete,
  readConnectionModels,
  readConnectionState,
  readConnectionTarget,
  readConnectionUsage,
} from "./input.js";
import type { VendorLoginOptions } from "./login.js";
import {
  type ConnectionResult,
  formatConnectionResult,
  redactConnectionResult,
} from "./output/index.js";
import { ConnectionNodeError } from "./resolve.js";
import { signInThroughNode } from "./signin.js";

const invalidInput = (error?: unknown) =>
  error instanceof CliArgumentError
    ? error
    : new CliArgumentError(
        "Invalid connection input. Use 'maia help connection' for usage.",
      );
type Operation<TParameters, TResult extends ConnectionResult> = {
  readonly input: () => unknown;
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
const writeResponse = (
  response: CliNodeResult<ConnectionResult>,
  parameters: unknown,
  context: CommandContext,
): number => {
  if (!response.ok) {
    const error = protocolErrorSchema.parse(response.error);
    return reportError(error, {
      ...context,
      ...(error.code === "outcome_unknown" ? recoveryFor(parameters) : {}),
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
const invoke = <TParameters, TResult extends ConnectionResult>(
  spec: Operation<TParameters, TResult>,
  context: CommandContext,
) =>
  request(spec).pipe(
    Effect.map(({ parameters, response }) =>
      writeResponse(response, parameters, context),
    ),
  );

const usage = (tokens: readonly string[], context: CommandContext) =>
  invoke(
    {
      input: () => {
        const parsed = readConnectionUsage(tokens);
        return {
          connectionId: parsed.connection,
          ...(parsed.refresh ? { refresh: true } : {}),
        };
      },
      operation: context.dependencies.showConnectionUsage,
      parameters: connectionUsageShowParametersSchema,
    },
    context,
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
const leaf =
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

/** `maia connection create`. */
export const runConnectionCreate = leaf((tokens, context) =>
  invoke(
    {
      input: () => readConnectionCreate(tokens),
      operation: context.dependencies.createConnection,
      parameters: connectionCreateParametersSchema,
    },
    context,
  ),
);

/** `maia connection list`. */
export const runConnectionList = leaf((tokens, context) =>
  invoke(
    {
      input: () => readConnectionList(tokens),
      operation: context.dependencies.listConnections,
      parameters: connectionListParametersSchema,
    },
    context,
  ),
);

/** `maia connection show <connection>`. */
export const runConnectionShow = leaf((tokens, context) =>
  invoke(
    {
      input: () => readConnectionTarget(tokens),
      operation: context.dependencies.showConnection,
      parameters: connectionShowParametersSchema,
    },
    context,
  ),
);

/** `maia connection models list --connection <connection>`. */
export const runConnectionModelsList = leaf((tokens, context) =>
  invoke(
    {
      input: () => readConnectionModels(tokens),
      operation: context.dependencies.listConnectionModels,
      parameters: connectionModelsListParametersSchema,
    },
    context,
  ),
);

/** `maia connection usage show <connection>`. */
export const runConnectionUsageShow = leaf(usage);

/** `maia connection login start <connection>`: the Node starts the vendor sign-in. */
export const runConnectionLoginStart = leaf(signInThroughNode);

const NO_CODE =
  "Give the one-time code the sign-in page shows on standard input: one word, at most 4096 characters, with its '#' part.";

/** The one-time code on standard input, trimmed; a refusal never repeats it. */
const readLoginCode = (context: CommandContext) => {
  const { stdin } = context.io;
  return stdin === undefined
    ? Effect.fail(new CliArgumentError("Standard input is unavailable."))
    : recoverStdin(
        stdin({ label: "sign-in code", maxBytes: 8 * 1024, maxChunks: 8 }),
        () => new CliArgumentError(NO_CODE),
      ).pipe(
        Effect.map((text) => text.trim()),
        Effect.filterOrFail(
          (code) => /^\S{1,4096}$/u.test(code),
          () => new CliArgumentError(NO_CODE),
        ),
      );
};

/**
 * `maia connection login complete <connection> --code-stdin`: hands the
 * one-time code to the sign-in `login start --pasted-code` left waiting. The
 * code comes on standard input alone and goes into the request body alone;
 * no output, error or log repeats it. A retry after an unknown outcome
 * passes the same `--command-id` and the same code.
 */
export const runConnectionLoginComplete = leaf((tokens, context) =>
  Effect.try({
    catch: invalidInput,
    try: () => readConnectionLoginComplete(tokens),
  }).pipe(
    Effect.flatMap((input) =>
      Effect.flatMap(readLoginCode(context), (authorizationCode) =>
        invoke(
          {
            input: () => ({ ...input, authorizationCode }),
            operation: context.dependencies.completeConnectionLogin,
            parameters: connectionLoginCompleteParametersSchema,
          },
          context,
        ),
      ),
    ),
  ),
);

/** `maia connection capacity set <connection> --max-sessions <1..64>`. */
export const runConnectionCapacitySet = leaf((tokens, context) =>
  invoke(
    {
      input: () => readConnectionCapacity(tokens),
      operation: context.dependencies.setConnectionCapacity,
      parameters: connectionCapacitySetParametersSchema,
    },
    context,
  ),
);

const stateLeaf = (state: "disabled" | "enabled") =>
  leaf((tokens, context) =>
    invoke(
      {
        input: () => readConnectionState(tokens, state),
        operation: context.dependencies.setConnectionState,
        parameters: connectionStateSetParametersSchema,
      },
      context,
    ),
  );

/** `maia connection enable <connection>`. */
export const runConnectionEnable = stateLeaf("enabled");
/** `maia connection disable <connection>`. */
export const runConnectionDisable = stateLeaf("disabled");

export type VendorLogin = (
  connection: Connection,
  options: VendorLoginOptions,
) => Effect.Effect<number, unknown>;
