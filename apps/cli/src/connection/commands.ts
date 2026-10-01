import {
  type Connection,
  connectionCapacitySetParametersSchema,
  connectionCreateParametersSchema,
  connectionListParametersSchema,
  connectionShowParametersSchema,
  connectionStateSetParametersSchema,
  connectionUsageShowParametersSchema,
  protocolErrorSchema,
} from "@maiaos/sdk";
import { Effect } from "effect";

import { CliArgumentError } from "../command-line/arguments.js";
import type { CommandContext } from "../command-line/context.js";
import { reportError, writeSuccess } from "../command-line/output.js";
import type { CliNodeResult } from "../local-node/client.js";

import { addConnection } from "./add.js";
import {
  readConnectionCapacity,
  readConnectionCreate,
  readConnectionList,
  readConnectionLogin,
  readConnectionState,
  readConnectionTarget,
  readConnectionUsage,
} from "./input.js";
import { runVendorLogin, type VendorLoginOptions } from "./login.js";
import {
  type ConnectionResult,
  redactConnection,
  redactConnectionResult,
} from "./output.js";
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
    const raw = yield* Effect.try({ catch: invalidInput, try: spec.input });
    const exact = yield* withExactConnection(context, raw);
    const parameters = yield* Effect.try({
      catch: invalidInput,
      try: () => spec.parameters.parse(exact),
    });
    const operation = spec.operation;
    if (operation === undefined)
      return yield* Effect.fail(new Error("Missing connection client."));
    const response = yield* Effect.tryPromise({
      catch: () => new Error("Connection request failed."),
      try: () => operation(parameters),
    }).pipe(Effect.catch(() => Effect.succeed(boundaryFailure(parameters))));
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
    context.json,
    context.io,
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

const writeLogin = (
  connection: Connection,
  status: number,
  context: CommandContext,
): number => {
  if (status !== 0)
    return reportError(
      {
        code: "login_failed",
        message: `The ${connection.executor} sign-in exited with status ${String(status)}.`,
        retryable: true,
      },
      context,
    );
  writeSuccess(
    {
      command: "connection.login",
      result: {
        connection: redactConnection(connection),
        method: "connection.login",
      },
    },
    context.json,
    context.io,
  );
  return 0;
};
const signIn = (
  connection: Connection,
  options: VendorLoginOptions,
  context: CommandContext,
) =>
  connection.state === "enabled"
    ? Effect.tryPromise({
        catch: () => new Error("The vendor sign-in could not start."),
        try: () =>
          (context.dependencies.runVendorLogin ?? runVendorLogin)(
            connection,
            options,
          ),
      }).pipe(Effect.map((status) => writeLogin(connection, status, context)))
    : Effect.fail(
        new CliArgumentError("Enable the connection before signing in."),
      );
const login = (tokens: readonly string[], context: CommandContext) =>
  Effect.gen(function* () {
    const target = yield* Effect.try({
      catch: invalidInput,
      try: () => readConnectionLogin(tokens),
    });
    const shown = yield* request(
      {
        input: () => ({ connectionId: target.connectionId }),
        operation: context.dependencies.showConnection,
        parameters: connectionShowParametersSchema,
      },
      context,
    );
    return shown.response.ok
      ? yield* signIn(
          shown.response.value.connection,
          { deviceCode: target.deviceCode },
          context,
        )
      : writeResponse(shown.response, shown.parameters, context);
  });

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

const showOne = (rest: readonly string[], context: CommandContext) =>
  invoke(
    {
      input: () =>
        readConnectionTarget(rest, "maia connection show <connection-id>"),
      operation: context.dependencies.showConnection,
      parameters: connectionShowParametersSchema,
    },
    context,
  );
const readOperations = (
  action: string | undefined,
  rest: readonly string[],
  context: CommandContext,
) => {
  if (action === "list")
    return invoke(
      {
        input: () => readConnectionList(rest),
        operation: context.dependencies.listConnections,
        parameters: connectionListParametersSchema,
      },
      context,
    );
  if (action === "show") return showOne(rest, context);
  return action === "usage"
    ? usage(rest, context)
    : Effect.fail(invalidInput());
};
const signInOperations = (
  action: string | undefined,
  rest: readonly string[],
  context: CommandContext,
) => {
  if (action === "add") return addConnection(rest, context);
  if (action === "login") return login(rest, context);
  return action === "signin"
    ? signInThroughNode(rest, context)
    : readOperations(action, rest, context);
};
const changeOperations = (
  action: string | undefined,
  rest: readonly string[],
  context: CommandContext,
) => {
  if (action === "limit")
    return invoke(
      {
        input: () => readConnectionCapacity(rest),
        operation: context.dependencies.setConnectionCapacity,
        parameters: connectionCapacitySetParametersSchema,
      },
      context,
    );
  if (action === "enable" || action === "disable")
    return invoke(
      {
        input: () =>
          readConnectionState(
            rest,
            action === "enable" ? "enabled" : "disabled",
          ),
        operation: context.dependencies.setConnectionState,
        parameters: connectionStateSetParametersSchema,
      },
      context,
    );
  return signInOperations(action, rest, context);
};
const program = (tokens: readonly string[], context: CommandContext) => {
  const [action, ...rest] = tokens;
  if (action === "create")
    return invoke(
      {
        input: () => readConnectionCreate(rest),
        operation: context.dependencies.createConnection,
        parameters: connectionCreateParametersSchema,
      },
      context,
    );
  return changeOperations(action, rest, context);
};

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

export const runConnectionCommand = (
  tokens: readonly string[],
  context: CommandContext,
): Promise<number> =>
  Effect.runPromise(
    program(tokens, context).pipe(
      Effect.catch((error) => Effect.sync(() => reportFailure(error, context))),
    ),
  );

export type VendorLogin = (
  connection: Connection,
  options: VendorLoginOptions,
) => Promise<number>;
