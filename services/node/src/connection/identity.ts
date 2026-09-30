import { createHash } from "node:crypto";

import { type ConnectionMutationRequest, nullValue } from "./contract.js";

const canonicalInput = (
  request: ConnectionMutationRequest,
): readonly unknown[] => {
  if (request.method === "connection.create") {
    const value = request.parameters;
    return [
      value.commandId,
      value.name,
      value.executor,
      value.configRootKind,
      value.maxConcurrentSessions ?? nullValue,
    ];
  }
  if (request.method === "connection.state.set") {
    const value = request.parameters;
    return [
      value.commandId,
      value.connectionId,
      value.expectedRevision,
      value.state,
    ];
  }
  const value = request.parameters;
  return [
    value.commandId,
    value.connectionId,
    value.expectedRevision,
    value.maxConcurrentSessions,
  ];
};

export const connectionCommandIdentity = (
  actorId: string,
  request: ConnectionMutationRequest,
) => ({
  actorId,
  commandId: request.parameters.commandId,
  method: request.method,
  requestDigest: createHash("sha256")
    .update(
      JSON.stringify([
        "maia.connection/command/v1",
        actorId,
        request.method,
        canonicalInput(request),
      ]),
    )
    .digest("hex"),
});
