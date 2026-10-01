import { mkdir } from "node:fs/promises";

import type { Connection } from "@maiaos/protocol";
import { Effect } from "effect";

import { showAuthenticatedClientContext } from "../invocation-context/application.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors.js";

import type { ConnectionRequest, ConnectionResult } from "./contract.js";
import type { ConnectionDatabaseOperations } from "./database-operations.js";
import type { ConnectionUsageService } from "./usage/service.js";

type Services = {
  /** Vendor probes and sign-in; absent where the Node launches no vendor. */
  readonly connectionUsage?: ConnectionUsageService;
  readonly database: ConnectionDatabaseOperations;
  readonly profile: string;
};
type LoginRequest = Extract<
  ConnectionRequest,
  { readonly method: "connection.login.start" }
>;
type UsageRequest = Extract<
  ConnectionRequest,
  { readonly method: "connection.usage.show" }
>;

const operatorRequired = () =>
  makeNodeRuntimeError(
    "authentication_failed",
    "Connections require an authenticated operator without an Invocation attachment.",
  );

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

const refuse = (message: string) =>
  Effect.fail(makeNodeRuntimeError("configuration_invalid", message));

/** Checked before the vendor starts anything, so a refused request leaves no login running. */
const requireLoginTarget = (
  connection: Connection,
  request: LoginRequest,
): Effect.Effect<void, NodeRuntimeError> => {
  if (connection.revision !== request.parameters.expectedRevision)
    return Effect.fail(
      makeNodeRuntimeError(
        "storage_conflict",
        "The connection changed since the expected revision.",
        true,
      ),
    );
  if (connection.state !== "enabled")
    return refuse("Enable the connection before signing in.");
  if (connection.configRoot.kind !== "maia-managed")
    return refuse(
      "A system-default account signs in with the vendor CLI itself; Maia signs in Maia-managed roots only.",
    );
  return Effect.void;
};

const startLogin = Effect.fn("Connection.startLogin")(function* (
  services: Services,
  actorId: string,
  request: LoginRequest,
) {
  const replay = yield* services.database.replayConnectionLogin(
    actorId,
    request,
  );
  if (replay !== undefined) return replay;
  const usage = services.connectionUsage;
  if (usage === undefined)
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "command_not_implemented",
        "This Node cannot start vendor sign-ins.",
      ),
    );
  const connection = yield* services.database.readConnection(
    request.parameters.connectionId,
  );
  yield* requireLoginTarget(connection, request);
  const login = yield* usage.startLogin(connection, request.parameters.flow);
  return yield* services.database.recordConnectionLogin(
    actorId,
    request,
    login,
  );
});

/** Reads the vendor first when asked; the stored record answers either way. */
const showUsage = Effect.fn("Connection.showUsage")(function* (
  services: Services,
  actorId: string,
  request: UsageRequest,
) {
  const usage = services.connectionUsage;
  if (request.parameters.refresh === true && usage !== undefined) {
    const connection = yield* services.database.readConnection(
      request.parameters.connectionId,
    );
    const snapshot = yield* usage.refresh(connection);
    yield* services.database.recordConnectionUsage(
      connection.connectionId,
      snapshot,
    );
  }
  return yield* services.database.executeConnectionRequest(actorId, request);
});

const dispatch = (
  services: Services,
  actorId: string,
  request: ConnectionRequest,
): Effect.Effect<ConnectionResult, NodeRuntimeError> => {
  if (request.method === "connection.login.start")
    return startLogin(services, actorId, request);
  if (request.method === "connection.usage.show")
    return showUsage(services, actorId, request);
  return services.database.executeConnectionRequest(actorId, request);
};

// Precondition: the Node transport authenticated the profile's operator.
// Attached Maia-launched principals never manage accounts.
export const executeConnectionRequest = Effect.fn("Connection.executeRequest")(
  function* (
    services: Services,
    request: ConnectionRequest,
    invocationCredential?: Uint8Array,
  ): Effect.fn.Return<ConnectionResult, NodeRuntimeError> {
    if (invocationCredential !== undefined)
      return yield* Effect.fail(operatorRequired());
    const client = yield* showAuthenticatedClientContext(services.profile);
    if (client.attachmentUsed || client.principal.kind !== "client")
      return yield* Effect.fail(operatorRequired());
    const result = yield* dispatch(services, client.actorId, request);
    if (request.method === "connection.create")
      yield* ensureConnectionConfigRoot(result);
    return result;
  },
);
