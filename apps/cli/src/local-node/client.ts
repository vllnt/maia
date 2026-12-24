import type {
  LocalNodeRequestOptions,
  LocalNodeStatusResult,
} from "@maiaos/sdk";
import type {
  LocalNodeEffectClient,
  NodeApiEffectDiscoveryOptions,
  SessionNodeApiEffectOptions,
} from "@maiaos/sdk/node/effect";
import * as Cause from "effect/Cause";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import {
  connectLocalNode,
  connectSession,
  discoveryOptionsFor,
  discoveryOptionsOf,
  explainingDiscovery,
  remoteDiscoveryDenied,
  sessionAttachmentDenied,
  sessionLaunchInvalid,
  sessionLaunchOf,
  sessionRemoteDenied,
} from "./node-connection/index.js";
import {
  operationError,
  outcomeCanBeAmbiguous,
  retryBriefSaturation,
} from "./node-error/index.js";
import {
  type CliMutationRecovery,
  type CliNodeBinding,
  type CliNodeConnection,
  type CliNodeConnector,
  type CliNodeEffect,
  type CliNodeOperationsOptions,
  type CliNodeResult,
  invalidNodeInput,
  newCliIdentifier,
  type ParameterSchema,
  type SessionCredentialFile,
} from "./node-operation/index.js";

export type CliNodeOperations = {
  /**
   * The same operations as an external coordinator (`maia mcp`): the Node
   * then admits the coordinator tool operations and no others.
   */
  readonly asCoordinator: () => CliNodeOperations;
  /**
   * Requires this launch's Session credential, even when both variables are
   * missing; with `file`, the credential that file holds at each connection.
   */
  readonly asSession: (file?: SessionCredentialFile) => CliNodeOperations;
  readonly readStatus: (
    includeHostHealth?: true,
  ) => Effect.Effect<LocalNodeStatusResult, unknown, SecureRandom.SecureRandom>;
  /** The connector reaches a remote Node, whose bridge carries a Session's stream. */
  readonly remote: boolean;
  /** Runs an operation on the connected Node, with the connection itself. */
  readonly runConnectionOperation: <TValue>(
    operation: (
      connection: CliNodeConnection,
    ) => Effect.Effect<TValue, unknown, SecureRandom.SecureRandom>,
  ) => CliNodeEffect<TValue>;
  readonly runDiscoveryOperation: <TValue>(
    operation: (
      options: NodeApiEffectDiscoveryOptions,
    ) => Effect.Effect<TValue, unknown, SecureRandom.SecureRandom>,
    recovery?: CliMutationRecovery,
  ) => CliNodeEffect<TValue>;
  readonly runNodeClientOperation: <TValue>(
    operation: (
      client: LocalNodeEffectClient,
      options: LocalNodeRequestOptions,
    ) => Effect.Effect<TValue, unknown>,
    recovery?: CliMutationRecovery,
  ) => CliNodeEffect<TValue>;
  // eslint-disable-next-line max-params -- Input, validator, SDK operation, and optional recovery are the established boundary.
  readonly runValidatedNodeOperation: <TParameters, TValue>(
    input: unknown,
    schema: ParameterSchema<TParameters>,
    operation: (
      client: LocalNodeEffectClient,
      parameters: TParameters,
      options: LocalNodeRequestOptions,
    ) => Effect.Effect<TValue, unknown>,
    recovery?: CliMutationRecovery,
  ) => CliNodeEffect<TValue>;
};

type LazyNodeDependencyInput<TModule, TClient> = {
  readonly arguments_: readonly unknown[];
  readonly binding: CliNodeBinding;
  readonly loadClient: () => Promise<TModule>;
  readonly makeClient: (module: TModule, node: CliNodeOperations) => TClient;
  readonly name: keyof TClient;
};

const failedOperation = <TValue>(
  error: unknown,
  recovery?: CliMutationRecovery,
): CliNodeResult<TValue> => ({
  error: operationError(error),
  ok: false,
  ...(recovery !== undefined && outcomeCanBeAmbiguous(error)
    ? { recovery }
    : {}),
});

/** Any failure or defect becomes the result's error; interruption stays interruption. */
const completeOperation = <TValue>(
  program: Effect.Effect<TValue, unknown, SecureRandom.SecureRandom>,
  recovery?: CliMutationRecovery,
): CliNodeEffect<TValue> =>
  program.pipe(
    Effect.map((value): CliNodeResult<TValue> => ({ ok: true, value })),
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.succeed(
            failedOperation<TValue>(Cause.squash(cause), recovery),
          ),
    ),
  );

/** Runs an SDK operation on the connected client under a fresh request ID. */
const nodeClientOperation =
  (
    connect: Effect.Effect<
      CliNodeConnection,
      unknown,
      SecureRandom.SecureRandom
    >,
  ): CliNodeOperations["runNodeClientOperation"] =>
  (operation, recovery) =>
    completeOperation(
      Effect.gen(function* () {
        const connection = yield* connect;
        return yield* retryBriefSaturation(
          newCliIdentifier("request").pipe(
            Effect.flatMap((messageId) =>
              operation(connection.client, { messageId }),
            ),
          ),
        );
      }),
      recovery,
    );

/** Validates the input before any discovery, then runs the SDK operation. */
const validatedNodeOperation =
  (
    runNodeClientOperation: CliNodeOperations["runNodeClientOperation"],
  ): CliNodeOperations["runValidatedNodeOperation"] =>
  // eslint-disable-next-line max-params -- Input, validator, SDK operation, and optional recovery are the established boundary.
  (input, schema, operation, recovery) => {
    const parameters = schema.safeParse(input);
    if (!parameters.success) return invalidNodeInput(parameters.error);
    return runNodeClientOperation(
      (client, requestOptions) =>
        operation(client, parameters.data, requestOptions),
      recovery,
    );
  };

/** The Session's own program when its credential file or launch environment has a credential, else the operator's. */
const asSessionOr = <TValue>(
  operator: Effect.Effect<TValue, unknown, SecureRandom.SecureRandom>,
  session: (
    launch: SessionNodeApiEffectOptions,
  ) => Effect.Effect<TValue, unknown, SecureRandom.SecureRandom>,
  options: Pick<CliNodeOperationsOptions, "requireSession" | "sessionFile">,
): Effect.Effect<TValue, unknown, SecureRandom.SecureRandom> => {
  const required = options.requireSession === true;
  return Effect.flatMap(
    sessionLaunchOf(options.sessionFile),
    Option.match({
      onNone: () => (required ? Effect.fail(sessionLaunchInvalid()) : operator),
      onSome: session,
    }),
  );
};

/** The same discovery, marked as an external coordinator's. */
const coordinatorOptions = (
  options: CliNodeOperationsOptions,
): CliNodeOperationsOptions => ({
  ...options,
  discoveryOptions: Effect.map(
    discoveryOptionsOf(options.discoveryOptions),
    (discovered) => ({ ...discovered, principal: "coordinator" as const }),
  ),
});

const boundSession = (options: CliNodeOperationsOptions) =>
  options.remote === true
    ? () => Effect.fail(sessionRemoteDenied())
    : connectSession;

/** Attached operations use this machine's channel: a remote Node or a Session credential refuses them. */
const discoveryOperation = <TValue>(
  options: CliNodeOperationsOptions,
  discoveryOptions: Effect.Effect<NodeApiEffectDiscoveryOptions, unknown>,
  operation: (
    discovered: NodeApiEffectDiscoveryOptions,
  ) => Effect.Effect<TValue, unknown, SecureRandom.SecureRandom>,
): Effect.Effect<TValue, unknown, SecureRandom.SecureRandom> =>
  options.remote === true
    ? Effect.fail(remoteDiscoveryDenied())
    : asSessionOr(
        Effect.flatMap(discoveryOptions, operation),
        () => Effect.fail(sessionAttachmentDenied()),
        { ...options, requireSession: false },
      );

/** The connector of one command: a local one explains a failed discovery. */
const connectorOf = (options: CliNodeOperationsOptions): CliNodeConnector => {
  const connector = options.connector ?? connectLocalNode;
  return options.remote === true ? connector : explainingDiscovery(connector);
};

/** A command that must act as a Session: from its credential file, or from its launch variables without one. */
const sessionOptions = (
  options: CliNodeOperationsOptions,
  file: SessionCredentialFile | undefined,
): CliNodeOperationsOptions => ({
  ...options,
  requireSession: true,
  ...(file === undefined ? {} : { sessionFile: file }),
});

const statusOf = (
  { client, status }: CliNodeConnection,
  includeHostHealth: true | undefined,
) =>
  includeHostHealth === true
    ? Effect.flatMap(newCliIdentifier("request"), (messageId) =>
        client.status({ hostHealth: "pressure", messageId }),
      ).pipe(Effect.orElseSucceed(() => status))
    : Effect.succeed(status);

/**
 * The Node operations of one command, sharing its discovery options and
 * connector. A Session's launch credential replaces both: the command then
 * acts as that Session, within its role.
 */
export const makeCliNodeOperations = (
  options: CliNodeOperationsOptions = {},
): CliNodeOperations => {
  const discoveryOptions = discoveryOptionsOf(options.discoveryOptions);
  const connect = asSessionOr(
    Effect.flatMap(discoveryOptions, connectorOf(options)),
    boundSession(options),
    options,
  );
  const runNodeClientOperation = nodeClientOperation(connect);
  return {
    asCoordinator: () => makeCliNodeOperations(coordinatorOptions(options)),
    asSession: (file) => makeCliNodeOperations(sessionOptions(options, file)),
    readStatus: (includeHostHealth) =>
      Effect.flatMap(connect, (entry) => statusOf(entry, includeHostHealth)),
    remote: options.remote === true,
    runConnectionOperation: (operation) =>
      completeOperation(Effect.flatMap(connect, operation)),
    runDiscoveryOperation: (operation, recovery) =>
      completeOperation(
        discoveryOperation(options, discoveryOptions, operation),
        recovery,
      ),
    runNodeClientOperation,
    runValidatedNodeOperation: validatedNodeOperation(runNodeClientOperation),
  };
};

/** Loads a command module on first use and runs one of its Node operations. */
export const runLazyNodeDependency = <TModule, TClient>(
  input: LazyNodeDependencyInput<TModule, TClient>,
): Effect.Effect<unknown, unknown, SecureRandom.SecureRandom> =>
  Effect.promise(input.loadClient).pipe(
    Effect.flatMap((clientModule) => {
      const { connector, profile, remote } = input.binding;
      const client = input.makeClient(
        clientModule,
        makeCliNodeOperations({
          ...(connector === undefined ? {} : { connector }),
          discoveryOptions: discoveryOptionsFor(profile),
          ...(remote === true ? { remote: true } : {}),
        }),
      );
      const operation = client[input.name] as (
        ...arguments_: readonly unknown[]
      ) => Effect.Effect<unknown, unknown, SecureRandom.SecureRandom>;
      return operation(...input.arguments_);
    }),
  );
