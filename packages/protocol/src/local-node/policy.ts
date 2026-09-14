export const LOCAL_NODE_CONNECTION_DESCRIPTOR_VERSION = 2;
export const LOCAL_NODE_TOKEN_LENGTH = 43;
export const MAX_LOCAL_NODE_CONNECTION_DESCRIPTOR_BYTES = 8192;
export const MAX_LOCAL_NODE_FRAME_BYTES = 1_048_576;
export const MAX_LOCAL_NODE_STARTUP_RECORD_BYTES = 8192;
export const LOCAL_NODE_MAX_UNIX_SOCKET_PATH_BYTES = 100;
export const LOCAL_NODE_FRAME_HEADER_BYTES = 4;
export const LOCAL_NODE_INCOMPLETE_FRAME_TIMEOUT_MS = 5000;
export const LOCAL_NODE_MAX_CONNECTIONS = 8;
export const LOCAL_NODE_MAX_FRAME_CHUNKS = 4096;

export const NODE_API_SCHEMA_VERSION = "maia.node-api/v1";
export const NODE_API_CONNECTION_DESCRIPTOR_VERSION = 1;

export const NODE_API_LOOPBACK_HOST = "127.0.0.1";
export const NODE_API_OPERATION_PATH = "/api/v1/operations";
export const NODE_API_OBSERVATION_PATH = "/api/v1/observations";
export const NODE_API_HTTP_METHOD = "POST";
export const NODE_API_JSON_CONTENT_TYPE = "application/json";
export const NODE_API_AUTHORIZATION_HEADER = "authorization";
export const NODE_API_INVOCATION_CREDENTIAL_HEADER =
  "x-maia-invocation-credential";
export const NODE_API_WEBSOCKET_PROTOCOL = "maia.node.observations.v1";

export const MAX_NODE_API_BODY_BYTES = 1_048_576;
export const MAX_NODE_API_CONNECTION_DESCRIPTOR_BYTES = 8192;
export const MAX_NODE_API_HEADER_BYTES = 16_384;
export const MAX_NODE_API_HEADER_COUNT = 64;
export const MAX_NODE_API_OBSERVATION_FRAME_BYTES = 262_144;
export const MAX_NODE_API_OBSERVATION_BATCH_RECORDS = 64;
export const MAX_NODE_API_OBSERVATION_SCOPES = 16;
export const MAX_NODE_API_OBSERVED_AGGREGATES = 256;
export const MAX_NODE_API_SIGNED_CURSOR_LENGTH = 2048;
export const NODE_API_OBSERVATION_HEARTBEAT_MS = 5000;
export const NODE_API_OBSERVATION_MAX_MISSED_HEARTBEATS = 3;
export const NODE_API_OBSERVATION_QUEUE_RECORDS = 1024;
export const NODE_API_OBSERVATION_QUEUE_BYTES = 4 * 1024 * 1024;

export const NODE_API_WEBSOCKET_CLOSE_CODES = {
  authenticationFailed: 4401,
  cursorResetRequired: 4409,
  policyRevoked: 4403,
  protocolInvalid: 4400,
  saturated: 4429,
  serverShutdown: 4503,
} as const;

/**
 * The server authenticates every resumable cursor over these claims. It must
 * reject rather than reinterpret a cursor when any claim changes.
 */
export const NODE_API_SIGNED_CURSOR_BINDINGS = [
  "instanceId",
  "principalId",
  "policyRevision",
  "scopeDigest",
  "eventCursor",
] as const;
