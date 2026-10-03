import {
  type Connection,
  connectionCapacitySetParametersSchema,
  connectionCreateParametersSchema,
  connectionListParametersSchema,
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
import { ConnectionNodeError, resolveConnectionId } from "./resolve.js";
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

/** A connection argument may be the account's name; the Node always gets the exact id. */
const withExactConnection = (context: CommandContext, input: unknown) => {
  if (
    typeof input !== "object" ||
    input === null ||
    !("connectionId" in input) ||
    typeof input.connectionId !== "string"
  )
    return Effect.succeed(input);
  return resolveConnectionId(context, input.connectionId).pipe(
    Effect.map((connectionId) => ({ ...input, connectionId })),
  );
};

const request = <TParameters, TResult extends ConnectionResult>(
  spec: Operation<TParameters, TResult>,
  context: CommandContext,
) =>
  Effect.gen(function* () {
    const parsed = yield* Effect.try({ catch: invalidInput, try: spec.input });
    const raw = yield* fillCommandIdentifier(parsed);
    const exact = yield* withExactConnection(context, raw);
    const parameters = yield* Effect.try({
      catch: invalidInput,
      try: () => spec.parameters.parse(exact),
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
    return reportError(
      {
        code: error.code,
        message: error.message,
        retryable: error.retryable,
      },
      {
        ...context,
        ...(error.code === "outcome_unknown" ? recoveryFor(parameters) : {}),
      },
    );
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
  request(spec, context).pipe(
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

/** `maia connection capacity set <connection> --max-sessions <1..16>`. */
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
