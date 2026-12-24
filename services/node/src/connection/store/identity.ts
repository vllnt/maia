import { createHash } from "node:crypto";

import { type ConnectionMutationRequest, nullValue } from "../records/index.js";

/**
 * A gateway creation without its API key: the journal keeps no derivative of
 * the key, so a retried command id replays the first result. The name of the
 * environment variable that holds a key is not a secret and is part of the
 * input.
 */
const gatewayCreationInput = (
  value: Extract<
    ConnectionMutationRequest,
    { readonly method: "connection.gateway.create" }
  >["parameters"],
): readonly unknown[] => [
  value.commandId,
  value.name,
  value.baseUrl,
  value.maxConcurrentSessions ?? nullValue,
  value.apiKeyEnv ?? nullValue,
];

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
      ...(value.endpointHost === undefined ? [] : [value.endpointHost]),
    ];
  }
  if (request.method === "connection.gateway.create")
    return gatewayCreationInput(request.parameters);
  const value = request.parameters;
  const common = [value.commandId, value.connectionId, value.expectedRevision];
  switch (request.method) {
    case "connection.capacity.set":
      return [...common, request.parameters.maxConcurrentSessions];
    // The pasted code is a one-time credential: no digest carries it, so a
    // retried command id replays the first result.
    case "connection.login.complete":
      return [...common, request.parameters.loginId];
    case "connection.login.start":
      return [...common, request.parameters.flow];
    case "connection.state.set":
      return [...common, request.parameters.state];
  }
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
