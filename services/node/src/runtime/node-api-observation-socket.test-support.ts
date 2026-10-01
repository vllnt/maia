import { createHmac, randomBytes } from "node:crypto";

import { NodeWS } from "@effect/platform-node-shared/NodeSocket";
import {
  MAIA_PROTOCOL_VERSION,
  NODE_API_SCHEMA_VERSION,
  NODE_API_WEBSOCKET_PROTOCOL,
  type NodeApiObservationFrame,
  nodeApiObservationFrameSchema,
  type NodeApiObservationSubscribe,
  nodeApiObservationSubscribeSchema,
} from "@maiaos/protocol";

// Shared by the Node API server tests: one fixture identity and raw
// observation WebSocket helpers.
export const token = randomBytes(32).toString("base64url");
export const cursorSigningKey = randomBytes(32);
export const instanceId = "instance_node_api_server_test";

export const openWebSocket = (
  origin: string,
  autoPong = true,
): Promise<NodeWS.WebSocket> =>
  new Promise((resolve, reject) => {
    const socket = new NodeWS.WebSocket(
      `${origin.replace(/^http:/u, "ws:")}/api/v1/observations`,
      NODE_API_WEBSOCKET_PROTOCOL,
      { autoPong },
    );
    socket.once("error", reject);
    socket.once("open", () => {
      socket.off("error", reject);
      resolve(socket);
    });
  });

export const nextClose = (
  socket: NodeWS.WebSocket,
): Promise<{ readonly code: number; readonly reason: string }> =>
  new Promise((resolve) => {
    socket.once("close", (code, reason) => {
      resolve({ code, reason: reason.toString() });
    });
  });

export const nextFrame = (
  socket: NodeWS.WebSocket,
): Promise<NodeApiObservationFrame> =>
  new Promise((resolve, reject) => {
    socket.once("error", reject);
    socket.once("message", (data, binary) => {
      socket.off("error", reject);
      try {
        if (binary) throw new TypeError("Expected a text frame.");
        resolve(
          nodeApiObservationFrameSchema.parse(
            JSON.parse(data.toString()) as unknown,
          ),
        );
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  });

export const cursorForgedWithBearer = (): string => {
  const payload = Buffer.from(
    JSON.stringify({
      eventCursor: "0",
      instanceId,
      policyRevision: "0",
      principalId: "principal_local",
      scopeDigest: `sha256:${"a".repeat(64)}`,
      version: 1,
    }),
    "utf8",
  ).toString("base64url");
  const signature = createHmac("sha256", token)
    .update(payload)
    .digest("base64url");
  return `scur_${Buffer.from(`${payload}.${signature}`, "utf8").toString("base64url")}`;
};

export type SubscribeOptions = {
  readonly afterCursor?: string;
  readonly credential?: string;
  readonly maxBatchRecords?: number;
  readonly messageId?: string;
  readonly scopes?: NodeApiObservationSubscribe["parameters"]["scopes"];
};

export const subscriptionText = (overrides: SubscribeOptions = {}) => {
  const value: NodeApiObservationSubscribe =
    nodeApiObservationSubscribeSchema.parse({
      authentication: {
        scheme: "maia.node.bearer/v1",
        token: overrides.credential ?? token,
      },
      kind: "subscribe",
      messageId: overrides.messageId ?? "observation_request_01",
      operationId: "observe.events",
      parameters: {
        ...(overrides.afterCursor === undefined
          ? {}
          : { afterCursor: overrides.afterCursor }),
        maxBatchRecords: overrides.maxBatchRecords ?? 8,
        scopes: overrides.scopes ?? [{ instanceId, kind: "node" }],
      },
      protocolVersion: MAIA_PROTOCOL_VERSION,
      schemaVersion: NODE_API_SCHEMA_VERSION,
    });
  return JSON.stringify(value);
};

export const subscribe = (
  socket: NodeWS.WebSocket,
  overrides: SubscribeOptions = {},
) => {
  socket.send(subscriptionText(overrides));
};
