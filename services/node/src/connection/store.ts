import { localNodeRequestPayloadSchema } from "@maiaos/protocol";

import {
  asNodeRuntimeError,
  makeNodeRuntimeError,
} from "../runtime/errors/index.js";

import {
  type ConnectionRequest,
  type ConnectionResult,
  type ConnectionStoreContext,
  isConnectionRequest,
} from "./contract.js";
import { type ConnectionLogin, mutateConnection } from "./mutations.js";
import {
  listConnections,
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
    if (request.method === "connection.models.list")
      throw makeNodeRuntimeError(
        "command_not_implemented",
        "A gateway model list reads the gateway, not the store.",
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
