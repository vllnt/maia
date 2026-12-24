import { mkdir } from "node:fs/promises";

import { Effect, Redacted } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import {
  gatewayKeyRef,
  type SecretStoreService,
} from "../../secret-store/index.js";
import {
  type ConnectionRequest,
  type ConnectionResult,
  refuse,
} from "../records/index.js";

type GatewayCreateRequest = Extract<
  ConnectionRequest,
  { readonly method: "connection.gateway.create" }
>;

/** What a gateway create uses of the Node's services; the application's `Services` satisfies it. */
type GatewayCreateServices = {
  readonly database: {
    readonly executeConnectionRequest: (
      actorId: string,
      request: ConnectionRequest,
    ) => Effect.Effect<ConnectionResult, NodeRuntimeError>;
  };
  readonly secrets?: SecretStoreService;
};

/** Vendor CLIs write the login inside this owner-private directory; Maia never reads it. */
export const ensureConnectionConfigRoot = Effect.fn(
  "Connection.ensureConfigRoot",
)(function* (result: ConnectionResult) {
  if (!("connection" in result)) return;
  const { configRoot } = result.connection;
  if (configRoot.kind !== "maia-managed") return;
  yield* Effect.tryPromise({
    catch: () =>
      makeNodeRuntimeError(
        "storage_failed",
        "The connection config root could not be prepared.",
      ),
    try: () => mkdir(configRoot.path, { mode: 0o700, recursive: true }),
  });
});

/** The Node's secret store, checked against the key before any record exists. */
const requireStoreFor = (
  services: GatewayCreateServices,
  apiKey: string,
): Effect.Effect<SecretStoreService, NodeRuntimeError> => {
  const { secrets } = services;
  if (secrets === undefined)
    return Effect.fail(
      makeNodeRuntimeError(
        "command_not_implemented",
        "This Node has no secret store for gateway keys.",
      ),
    );
  return Buffer.byteLength(apiKey) > secrets.maximumBytes
    ? refuse(
        `The gateway API key is over the ${String(secrets.maximumBytes)}-byte limit of this Node's secret store.`,
      )
    : Effect.succeed(secrets);
};

/** Stores a key in the secret store; a key by reference has nothing to store. */
const keepGatewayKey = (
  secrets: SecretStoreService | undefined,
  connectionId: string,
  apiKey: string | undefined,
) =>
  secrets === undefined || apiKey === undefined
    ? Effect.succeed("referenced" as const)
    : secrets.put(gatewayKeyRef(connectionId), Redacted.make(apiKey));

/**
 * Journals the gateway record without its key, then stores the key in the
 * Node's secret store, or, for a key referenced by environment variable,
 * stores nothing: the Node reads the variable at each launch. A key over the
 * store's limit stops before the record exists. A retry with the same command
 * id replays the record and stores the key if the first attempt stopped before
 * it.
 */
export const createGateway = Effect.fn("Connection.createGateway")(function* (
  services: GatewayCreateServices,
  actorId: string,
  request: GatewayCreateRequest,
) {
  const { apiKey } = request.parameters;
  const secrets =
    apiKey === undefined ? undefined : yield* requireStoreFor(services, apiKey);
  const result = yield* services.database.executeConnectionRequest(
    actorId,
    request,
  );
  yield* ensureConnectionConfigRoot(result);
  if (
    result.method !== "connection.gateway.create" ||
    result.connection.configRoot.kind !== "maia-managed"
  )
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "storage_corrupt",
        "The gateway record has no Maia-managed root for its key.",
      ),
    );
  const keyCustody = yield* keepGatewayKey(
    secrets,
    result.connection.connectionId,
    apiKey,
  );
  return { ...result, keyCustody };
});
