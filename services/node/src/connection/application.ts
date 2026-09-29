import { mkdir } from "node:fs/promises";

import { Effect } from "effect";

import { showAuthenticatedClientContext } from "../invocation-context/application.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors.js";

import type { ConnectionRequest, ConnectionResult } from "./contract.js";
import type { ConnectionDatabaseOperations } from "./database-operations.js";

type Services = {
  readonly database: ConnectionDatabaseOperations;
  readonly profile: string;
};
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
    const result = yield* services.database.executeConnectionRequest(
      client.actorId,
      request,
    );
    if (request.method === "connection.create")
      yield* ensureConnectionConfigRoot(result);
    return result;
  },
);
