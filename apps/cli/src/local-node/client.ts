import { randomUUID } from "node:crypto";

import type {
  LocalNodeClient,
  LocalNodeRequestOptions,
  ProtocolError,
} from "@maiaos/sdk";
import { MaiaClientError, protocolErrorSchema } from "@maiaos/sdk";
import {
  connectLocalNode,
  type LocalNodeConnection,
  type LocalNodeDiscoveryOptions,
} from "@maiaos/sdk/node";
import * as Effect from "effect/Effect";

export type CliMutationRecovery = {
  readonly commandId: string;
};

export type CliNodeResult<TValue> =
  | {
      readonly error: ProtocolError;
      readonly ok: false;
      readonly recovery?: CliMutationRecovery;
    }
  | { readonly ok: true; readonly value: TValue };

export const newCliIdentifier = (prefix: "command" | "request"): string =>
  `${prefix}_${randomUUID().replaceAll("-", "")}`;

export const resolveCliDiscoveryOptions = (): LocalNodeDiscoveryOptions => {
  if (process.env.MAIA_CLI_TEST_MODE !== "1") return {};
  const runtimeRootOverride = process.env.MAIA_CLI_TEST_RUNTIME_ROOT;
  if (runtimeRootOverride === undefined) {
    throw new Error("The CLI test runtime root is missing.");
  }
  return { runtimeRootOverride };
};

export const connectCliLocalNode = (
  signal: AbortSignal,
): Promise<LocalNodeConnection> =>
  connectLocalNode({ ...resolveCliDiscoveryOptions(), signal });

const LOCAL_DEADLINE_ERROR: ProtocolError = {
  code: "deadline_exceeded",
  message: "Local request expired before dispatch.",
  retryable: true,
};
const LOCAL_OUTCOME_UNKNOWN_ERROR: ProtocolError = {
  code: "outcome_unknown",
  message: "Local request outcome unknown.",
  retryable: false,
};
const LOCAL_SATURATED_ERROR: ProtocolError = {
  code: "saturated",
  message: "Local node saturated.",
  retryable: true,
};

const localOperationError = (
  error: MaiaClientError,
): ProtocolError | undefined => {
  if (error.code === "deadline_exceeded") return LOCAL_DEADLINE_ERROR;
  if (error.code === "outcome_unknown") return LOCAL_OUTCOME_UNKNOWN_ERROR;
  if (error.code === "saturated") return LOCAL_SATURATED_ERROR;
};

const operationError = (error: unknown): ProtocolError => {
  const remoteError =
    error instanceof Error && "remoteError" in error
      ? error.remoteError
      : undefined;
  const parsed = protocolErrorSchema.safeParse(remoteError);
  if (parsed.success) return parsed.data;
  if (error instanceof MaiaClientError) {
    if (error.code === "invalid_request") {
      return {
        code: "invalid_argument",
        message: "Command input is invalid.",
        retryable: false,
      };
    }
    const local = localOperationError(error);
    if (local !== undefined) return local;
  }
  return {
    code: "node_unavailable",
    message: "Local Maia node unavailable.",
    retryable: true,
  };
};

export const outcomeCanBeAmbiguous = (error: unknown): boolean =>
  !(error instanceof MaiaClientError) ||
  (error.code !== "deadline_exceeded" &&
    error.code !== "invalid_request" &&
    error.code !== "saturated");

export const invalidNodeInput = <TValue>(): Promise<CliNodeResult<TValue>> =>
  Promise.resolve({
    error: {
      code: "invalid_argument",
      message: "The command input is invalid.",
      retryable: false,
    },
    ok: false,
  });

export const runNodeOperation = <TValue>(
  operation: (signal: AbortSignal) => Promise<TValue>,
  recovery?: CliMutationRecovery,
): Promise<CliNodeResult<TValue>> =>
  Effect.runPromise(
    Effect.tryPromise({
      catch: (cause) => ({ cause, error: operationError(cause) }),
      try: operation,
    }).pipe(
      Effect.map((value): CliNodeResult<TValue> => ({ ok: true, value })),
      Effect.catch(({ cause, error }) =>
        Effect.succeed<CliNodeResult<TValue>>({
          error,
          ok: false,
          ...(recovery !== undefined && outcomeCanBeAmbiguous(cause)
            ? { recovery }
            : {}),
        }),
      ),
    ),
  );

export const runNodeClientOperation = <TValue>(
  operation: (
    client: LocalNodeClient,
    options: LocalNodeRequestOptions,
  ) => Promise<TValue>,
  recovery?: CliMutationRecovery,
): Promise<CliNodeResult<TValue>> =>
  runNodeOperation(async (signal) => {
    const connection = await connectCliLocalNode(signal);
    return operation(connection.client, {
      messageId: newCliIdentifier("request"),
      signal,
    });
  }, recovery);

type ParameterSchema<TParameters> = {
  readonly safeParse: (
    input: unknown,
  ) =>
    | { readonly data: TParameters; readonly success: true }
    | { readonly success: false };
};

export const runValidatedNodeOperation = <TParameters, TValue>(
  ...[input, schema, operation, recovery]: readonly [
    input: unknown,
    schema: ParameterSchema<TParameters>,
    operation: (
      client: LocalNodeClient,
      parameters: TParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<TValue>,
    recovery?: CliMutationRecovery,
  ]
): Promise<CliNodeResult<TValue>> => {
  const parameters = schema.safeParse(input);
  if (!parameters.success) return invalidNodeInput();
  return runNodeClientOperation(
    (client, options) => operation(client, parameters.data, options),
    recovery,
  );
};
