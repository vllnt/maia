import { randomUUID } from "node:crypto";

import type {
  LocalNodeClient,
  LocalNodeRequestOptions,
  ProtocolError,
} from "@maiaos/sdk";
import { protocolErrorSchema } from "@maiaos/sdk";
import type {
  DiscoveredNodeApiConnection,
  NodeApiDiscoveryOptions,
} from "@maiaos/sdk/node";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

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

type CliDiscoveryOptions = Omit<NodeApiDiscoveryOptions, "signal">;

type CliNodeConnector = (
  options: NodeApiDiscoveryOptions,
) => Promise<DiscoveredNodeApiConnection>;

type CliNodeDiscoveryService = {
  readonly connect: Effect.Effect<DiscoveredNodeApiConnection, unknown>;
  readonly options: CliDiscoveryOptions;
};

export class CliNodeDiscovery extends Context.Service<
  CliNodeDiscovery,
  CliNodeDiscoveryService
>()("@maiaos/cli/CliNodeDiscovery") {}

export const newCliIdentifier = (prefix: "command" | "request"): string =>
  `${prefix}_${randomUUID().replaceAll("-", "")}`;

export const resolveCliDiscoveryOptions = (): CliDiscoveryOptions => {
  if (process.env.MAIA_CLI_TEST_MODE !== "1") return {};
  const runtimeRootOverride = process.env.MAIA_CLI_TEST_RUNTIME_ROOT;
  if (runtimeRootOverride === undefined) {
    throw new Error("The CLI test runtime root is missing.");
  }
  return { runtimeRootOverride };
};

const connectNode: CliNodeConnector = async (options) => {
  const { connectNodeApi } = await import("@maiaos/sdk/node");
  return connectNodeApi(options);
};

export const makeCliNodeDiscoveryLayer = (
  options: CliDiscoveryOptions,
  connector: CliNodeConnector = connectNode,
): Layer.Layer<CliNodeDiscovery> => {
  const immutableOptions = Object.freeze({ ...options });
  return Layer.succeed(CliNodeDiscovery, {
    connect: Effect.tryPromise({
      catch: (error) => error,
      try: (signal) => connector({ ...immutableOptions, signal }),
    }),
    options: immutableOptions,
  });
};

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

const maiaClientErrorCode = (error: unknown): string | undefined => {
  if (
    !(error instanceof Error) ||
    error.name !== "MaiaClientError" ||
    !("code" in error) ||
    typeof error.code !== "string"
  )
    return undefined;
  return error.code;
};

const localOperationError = (code: string): ProtocolError | undefined => {
  if (code === "deadline_exceeded") return LOCAL_DEADLINE_ERROR;
  if (code === "outcome_unknown") return LOCAL_OUTCOME_UNKNOWN_ERROR;
  if (code === "saturated") return LOCAL_SATURATED_ERROR;
};

const operationError = (error: unknown): ProtocolError => {
  const remoteError =
    error instanceof Error && "remoteError" in error
      ? error.remoteError
      : undefined;
  const parsed = protocolErrorSchema.safeParse(remoteError);
  if (parsed.success) return parsed.data;
  const clientErrorCode = maiaClientErrorCode(error);
  if (clientErrorCode === "invalid_request") {
    return {
      code: "invalid_argument",
      message: "Command input is invalid.",
      retryable: false,
    };
  }
  if (clientErrorCode !== undefined) {
    const local = localOperationError(clientErrorCode);
    if (local !== undefined) return local;
  }
  return {
    code: "node_unavailable",
    message: "Local Maia node unavailable.",
    retryable: true,
  };
};

export const outcomeCanBeAmbiguous = (error: unknown): boolean =>
  maiaClientErrorCode(error) === "outcome_unknown";

export const invalidNodeInput = <TValue>(): Promise<CliNodeResult<TValue>> =>
  Promise.resolve({
    error: {
      code: "invalid_argument",
      message: "The command input is invalid.",
      retryable: false,
    },
    ok: false,
  });

export type ParameterSchema<TParameters> = {
  readonly safeParse: (
    input: unknown,
  ) =>
    | { readonly data: TParameters; readonly success: true }
    | { readonly success: false };
};

export type CliNodeOperations = {
  readonly readStatus: () => Promise<DiscoveredNodeApiConnection["status"]>;
  readonly runDiscoveryOperation: <TValue>(
    operation: (options: NodeApiDiscoveryOptions) => Promise<TValue>,
    recovery?: CliMutationRecovery,
  ) => Promise<CliNodeResult<TValue>>;
  readonly runNodeClientOperation: <TValue>(
    operation: (
      client: LocalNodeClient,
      options: LocalNodeRequestOptions,
    ) => Promise<TValue>,
    recovery?: CliMutationRecovery,
  ) => Promise<CliNodeResult<TValue>>;
  readonly runNodeOperation: <TValue>(
    operation: (signal: AbortSignal) => Promise<TValue>,
    recovery?: CliMutationRecovery,
  ) => Promise<CliNodeResult<TValue>>;
  // eslint-disable-next-line max-params -- Input, validator, SDK operation, and optional recovery are the established boundary.
  readonly runValidatedNodeOperation: <TParameters, TValue>(
    input: unknown,
    schema: ParameterSchema<TParameters>,
    operation: (
      client: LocalNodeClient,
      parameters: TParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<TValue>,
    recovery?: CliMutationRecovery,
  ) => Promise<CliNodeResult<TValue>>;
};

type CliNodeOperationsOptions = {
  readonly connector?: CliNodeConnector;
  readonly discoveryOptions?: (() => CliDiscoveryOptions) | CliDiscoveryOptions;
};

type LazyNodeDependencyInput<TModule, TClient> = {
  readonly arguments_: readonly unknown[];
  readonly loadClient: () => Promise<TModule>;
  readonly makeClient: (module: TModule, node: CliNodeOperations) => TClient;
  readonly name: keyof TClient;
  readonly profile?: string;
};

// eslint-disable-next-line max-lines-per-function -- One factory closes all operations over the same immutable discovery service.
export const makeCliNodeOperations = (
  options: CliNodeOperationsOptions = {},
): CliNodeOperations => {
  const optionsSource = options.discoveryOptions ?? resolveCliDiscoveryOptions;
  const resolveOptions = (): CliDiscoveryOptions =>
    typeof optionsSource === "function" ? optionsSource() : optionsSource;
  const provideDiscovery = <TValue>(
    program: Effect.Effect<TValue, unknown, CliNodeDiscovery>,
  ): Effect.Effect<TValue, unknown> =>
    Effect.try({
      catch: (error) => error,
      try: resolveOptions,
    }).pipe(
      Effect.flatMap((discoveryOptions) =>
        program.pipe(
          Effect.provide(
            makeCliNodeDiscoveryLayer(
              discoveryOptions,
              options.connector ?? connectNode,
            ),
          ),
        ),
      ),
    );

  const complete = <TValue>(
    program: Effect.Effect<TValue, unknown, CliNodeDiscovery>,
    recovery?: CliMutationRecovery,
  ): Promise<CliNodeResult<TValue>> =>
    Effect.runPromise(
      provideDiscovery(program).pipe(
        Effect.map((value): CliNodeResult<TValue> => ({ ok: true, value })),
        Effect.catch((error) =>
          Effect.succeed<CliNodeResult<TValue>>({
            error: operationError(error),
            ok: false,
            ...(recovery !== undefined && outcomeCanBeAmbiguous(error)
              ? { recovery }
              : {}),
          }),
        ),
      ),
    );

  const runNodeOperation: CliNodeOperations["runNodeOperation"] = (
    operation,
    recovery,
  ) =>
    complete(
      Effect.tryPromise({
        catch: (error) => error,
        try: operation,
      }),
      recovery,
    );

  const runDiscoveryOperation: CliNodeOperations["runDiscoveryOperation"] = (
    operation,
    recovery,
  ) =>
    complete(
      Effect.gen(function* () {
        const discovery = yield* CliNodeDiscovery;
        return yield* Effect.tryPromise({
          catch: (error) => error,
          try: (signal) => operation({ ...discovery.options, signal }),
        });
      }),
      recovery,
    );

  const runNodeClientOperation: CliNodeOperations["runNodeClientOperation"] = (
    operation,
    recovery,
  ) =>
    complete(
      Effect.gen(function* () {
        const discovery = yield* CliNodeDiscovery;
        const connection = yield* discovery.connect;
        return yield* Effect.tryPromise({
          catch: (error) => error,
          try: (signal) =>
            operation(connection.client, {
              messageId: newCliIdentifier("request"),
              signal,
            }),
        });
      }),
      recovery,
    );

  const runValidatedNodeOperation: CliNodeOperations["runValidatedNodeOperation"] =
    // eslint-disable-next-line max-params -- Input, validator, SDK operation, and optional recovery are the established boundary.
    (input, schema, operation, recovery) => {
      const parameters = schema.safeParse(input);
      if (!parameters.success) return invalidNodeInput();
      return runNodeClientOperation(
        (client, requestOptions) =>
          operation(client, parameters.data, requestOptions),
        recovery,
      );
    };

  return {
    readStatus: () =>
      Effect.runPromise(
        provideDiscovery(
          Effect.gen(function* () {
            const discovery = yield* CliNodeDiscovery;
            return (yield* discovery.connect).status;
          }),
        ),
      ),
    runDiscoveryOperation,
    runNodeClientOperation,
    runNodeOperation,
    runValidatedNodeOperation,
  };
};

export const runLazyNodeDependency = <TModule, TClient>(
  input: LazyNodeDependencyInput<TModule, TClient>,
): Promise<unknown> =>
  Effect.runPromise(
    Effect.promise(input.loadClient).pipe(
      Effect.flatMap((clientModule) => {
        const discoveryOptions = (): NodeApiDiscoveryOptions => ({
          ...resolveCliDiscoveryOptions(),
          ...(input.profile === undefined ? {} : { profile: input.profile }),
        });
        const client = input.makeClient(
          clientModule,
          makeCliNodeOperations({ discoveryOptions }),
        );
        const operation = client[input.name] as (
          ...arguments_: readonly unknown[]
        ) => Promise<unknown>;
        return Effect.promise(() => operation(...input.arguments_));
      }),
    ),
  );

const defaultCliNodeOperations = makeCliNodeOperations();

export const connectCliLocalNode = async (
  signal: AbortSignal,
): Promise<DiscoveredNodeApiConnection> => {
  const { connectNodeApi } = await import("@maiaos/sdk/node");
  return connectNodeApi({ ...resolveCliDiscoveryOptions(), signal });
};

export const runNodeOperation = defaultCliNodeOperations.runNodeOperation;
export const runNodeClientOperation =
  defaultCliNodeOperations.runNodeClientOperation;
export const runValidatedNodeOperation =
  defaultCliNodeOperations.runValidatedNodeOperation;
