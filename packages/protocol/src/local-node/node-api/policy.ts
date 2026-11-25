export const LOCAL_NODE_TOKEN_LENGTH = 43;
export const MAX_LOCAL_NODE_FRAME_BYTES = 1_048_576;
export const LOCAL_NODE_MAX_UNIX_SOCKET_PATH_BYTES = 100;

export const NODE_API_SCHEMA_VERSION = "maia.node-api/v1";
export const NODE_API_CONNECTION_DESCRIPTOR_VERSION = 1;

export const NODE_API_LOOPBACK_HOST = "127.0.0.1";
export const NODE_API_OPERATION_PATH = "/api/v1/operations";
/**
 * The remote MCP endpoint (B3): Streamable HTTP on the loopback listener
 * alone, never on the private-network listener (D-230). `Authorization:
 * Bearer <token>` names a bot principal; no other credential reaches it.
 */
export const NODE_API_MCP_PATH = "/mcp";
export const NODE_API_OBSERVATION_PATH = "/api/v1/observations";
export const NODE_API_HTTP_METHOD = "POST";
export const NODE_API_JSON_CONTENT_TYPE = "application/json";
export const NODE_API_AUTHORIZATION_HEADER = "authorization";
export const NODE_API_INVOCATION_CREDENTIAL_HEADER =
  "x-maia-invocation-credential";
export const NODE_API_WEBSOCKET_PROTOCOL = "maia.node.observations.v1";
/**
 * `Authorization: Maia-Session <credential>` authenticates one executor
 * Session with its own 32-byte credential (base64url) instead of the
 * operator's bearer; the Node admits that Session's role operations and no other.
 */
export const NODE_API_SESSION_CREDENTIAL_SCHEME = "Maia-Session";
export const NODE_API_SESSION_CREDENTIAL_BYTES = 32;
/**
 * `Authorization: Maia-Pairing <secret>` authenticates a paired client: with
 * its one-time code the Node admits `node.pairing.redeem` and nothing else;
 * with the credential that call returned it admits the registered operations
 * of the credential's role (N3). Both are 43 characters. Unlike a Session
 * credential, it also reaches the private-network listener.
 */
export const NODE_API_PAIRING_SCHEME = "Maia-Pairing";
/**
 * The local web panel (#389), served on the loopback listener alone and never
 * on the private-network listener. Its session cookie carries the path
 * `NODE_API_PANEL_PATH`, so the browser sends it under that prefix and nowhere
 * else. `POST` the one-time code of an operator pairing to the session path to
 * sign in, `DELETE` it to sign out. Each operation or ticket request carries
 * the cookie and the session value in `NODE_API_PANEL_SESSION_HEADER`; neither
 * works alone. A browser cannot set headers on an upgrade, so the panel's
 * observation upgrade carries a one-use ticket in its
 * `NODE_API_PANEL_TICKET_PARAMETER` query parameter, and its subscribe frame
 * presents the same ticket as its token.
 */
export const NODE_API_PANEL_PATH = "/panel/";
export const NODE_API_PANEL_SESSION_PATH = "/panel/session";
export const NODE_API_PANEL_OPERATION_PATH = "/panel/api/operations";
export const NODE_API_PANEL_OBSERVATION_PATH = "/panel/api/observations";
export const NODE_API_PANEL_OBSERVATION_TICKET_PATH =
  "/panel/api/observation-ticket";
export const NODE_API_PANEL_SESSION_HEADER = "x-maia-panel-session";
export const NODE_API_PANEL_TICKET_PARAMETER = "ticket";
/**
 * `x-maia-principal: coordinator`, beside the operator's bearer, makes the
 * request an external coordinator's (`maia mcp`): the Node admits the
 * coordinator tool operations and refuses the rest, so a coordinator never
 * answers an approval or confirms a preview. Without it, a request is a
 * person's operator request.
 */
export const NODE_API_PRINCIPAL_HEADER = "x-maia-principal";
export const NODE_API_COORDINATOR_PRINCIPAL = "coordinator";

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
