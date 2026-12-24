import type { Connection, ConnectionUsage } from "@maiaos/protocol";
import { Effect } from "effect";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import {
  type ConnectionRequest,
  type ConnectionResult,
  refuse,
} from "../records/index.js";
import type { ConnectionUsageService } from "../usage/index.js";

type UsageRequest = Extract<
  ConnectionRequest,
  { readonly method: "connection.usage.show" }
>;

/** What the stored-usage reads use of the Node's services; the application's `Services` satisfies it. */
type StoredUsageServices = {
  readonly connectionUsage?: ConnectionUsageService;
  readonly database: {
    readonly executeConnectionRequest: (
      actorId: string,
      request: ConnectionRequest,
    ) => Effect.Effect<ConnectionResult, NodeRuntimeError>;
    readonly readConnection: (
      connectionId: string,
    ) => Effect.Effect<Connection, NodeRuntimeError>;
    readonly recordConnectionUsage: (
      connectionId: string,
      usage: ConnectionUsage,
    ) => Effect.Effect<void, NodeRuntimeError>;
  };
};

/** Reads the vendor now and stores what it answered, or why it could not. */
export const refreshStoredUsage = (
  services: StoredUsageServices,
  usage: ConnectionUsageService,
  connection: Connection,
) =>
  usage
    .refresh(connection)
    .pipe(
      Effect.flatMap((snapshot) =>
        services.database.recordConnectionUsage(
          connection.connectionId,
          snapshot,
        ),
      ),
    );

/** Reads the vendor first when asked; the stored record answers either way. */
export const showUsage = Effect.fn("Connection.showUsage")(function* (
  services: StoredUsageServices,
  actorId: string,
  request: UsageRequest,
) {
  const connection = yield* services.database.readConnection(
    request.parameters.connectionId,
  );
  if (connection.executor === "gateway")
    return yield* refuse(
      "A gateway connection reports no account usage; the gateway keeps its own quotas.",
    );
  const usage = services.connectionUsage;
  if (request.parameters.refresh === true && usage !== undefined)
    yield* refreshStoredUsage(services, usage, connection);
  return yield* services.database.executeConnectionRequest(actorId, request);
});
