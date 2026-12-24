import { localNodeRequestPayloadSchema } from "@maiaos/protocol";

import {
  asNodeRuntimeError,
  makeNodeRuntimeError,
} from "../../runtime/errors/index.js";
import { executeAccessStoreRequest, isAccessRequest } from "../access/index.js";
import {
  type ConnectionRequest,
  type ConnectionResult,
  type ConnectionStoreContext,
  isConnectionRequest,
} from "../records/index.js";

import { type ConnectionLogin, mutateConnection } from "./mutations.js";
import {
  listConnections,
  requireConnection,
  showConnection,
  showConnectionUsage,
} from "./reads.js";

const decodeRequest = (request: ConnectionRequest): ConnectionRequest => {
  try {
    const parsed = localNodeRequestPayloadSchema.parse(request);
    if (isConnectionRequest(parsed)) return parsed;
  } catch {
    throw makeNodeRuntimeError(
      "frame_invalid",
      "The connection request is invalid.",
    );
  }
  throw makeNodeRuntimeError(
    "frame_invalid",
    "The connection method is invalid.",
  );
};

/** Requests the application answers from a gateway, a vendor CLI, npm, the integration authorization or the executor registry. */
const readsVendor = (
  request: ConnectionRequest,
): request is Extract<
  ConnectionRequest,
  {
    readonly method:
      | "connection.detect"
      | "connection.executors.list"
      | "connection.executors.show"
      | "connection.models.list"
      | "connection.system.confirm"
      | "connection.system.preview"
      | "connection.upkeep.confirm"
      | "connection.upkeep.preview"
      | "connection.upkeep.refresh"
      | `harness.${string}`;
  }
> =>
  request.method === "connection.models.list" ||
  request.method === "connection.detect" ||
  request.method.startsWith("connection.executors.") ||
  request.method.startsWith("connection.system.") ||
  request.method.startsWith("connection.upkeep.") ||
  request.method.startsWith("harness.");

export const executeConnectionStoreRequest = (
  context: ConnectionStoreContext,
  input: ConnectionRequest,
  login?: ConnectionLogin,
): ConnectionResult => {
  const request = decodeRequest(input);
  try {
    if (request.method === "connection.list")
      return listConnections(context, request.parameters);
    if (request.method === "connection.show")
      return showConnection(context, request.parameters.connectionId);
    if (request.method === "connection.usage.show")
      return showConnectionUsage(context, request.parameters.connectionId);
    if (isAccessRequest(request))
      return executeAccessStoreRequest(context, request, requireConnection);
    if (readsVendor(request))
      throw makeNodeRuntimeError(
        "command_not_implemented",
        "This connection request reads a vendor, not the store.",
      );
    return mutateConnection(context, request, login);
  } catch (error) {
    throw asNodeRuntimeError(
      error,
      "storage_failed",
      "The connection request could not be completed.",
    );
  }
};
