import {
  MAIA_PROTOCOL_VERSION,
  MAX_NODE_API_BODY_BYTES,
} from "@maiaos/protocol";

export const messageId = "request_http_rejection";

export const remoteError = {
  code: "authentication_failed",
  message: "Node API bearer authentication failed.",
  retryable: false,
} as const;

export const saturated = {
  code: "saturated",
  message: "The Node API connection limit was reached.",
  retryable: true,
  saturation: "admission",
} as const;

export const hostRefusal = {
  code: "saturated",
  message:
    "Host disk headroom refused: measured 2.91 % free; required >= 10 % free (node.min_disk_free_percent).",
  resource: "disk",
  retryable: true,
  saturation: "host",
} as const;

export const refusal = (correlationId?: string, error: object = saturated) => ({
  ...(correlationId === undefined ? {} : { correlationId }),
  kind: "response",
  messageId: "response_http_rejection",
  payload: { error, ok: false },
  protocolVersion: MAIA_PROTOCOL_VERSION,
});

export const rejection = (
  correlationId?: string,
  code: string = remoteError.code,
) => ({
  ...(correlationId === undefined ? {} : { correlationId }),
  kind: "response",
  messageId: "response_http_rejection",
  payload: { error: { ...remoteError, code }, ok: false },
  protocolVersion: MAIA_PROTOCOL_VERSION,
});

const success = (correlationId?: string) => ({
  ...(correlationId === undefined ? {} : { correlationId }),
  kind: "response",
  messageId: "response_http_rejection",
  payload: { ok: true, result: { accepted: true, method: "node.shutdown" } },
  protocolVersion: MAIA_PROTOCOL_VERSION,
});

export type ResponseCase = {
  readonly body: string;
  readonly contentLength?: number;
  readonly contentType?: string;
  readonly redirected?: boolean;
  readonly status: number;
  readonly url?: ((origin: string) => string) | string;
};

export const correlationCases = [
  {
    body: rejection("another_request"),
    name: "explicitly mismatched error",
    status: 401,
  },
  {
    body: refusal("another_request"),
    name: "explicitly mismatched admission refusal",
    status: 429,
  },
  {
    body: refusal(undefined, { ...saturated, saturation: "account" }),
    name: "account saturation",
    status: 429,
  },
  {
    body: refusal(undefined, hostRefusal),
    name: "host saturation",
    status: 429,
  },
  {
    body: refusal(undefined, remoteError),
    name: "different code on the saturation status",
    status: 429,
  },
  {
    body: refusal(),
    name: "admission refusal on a different HTTP status",
    status: 503,
  },
  {
    body: refusal(),
    name: "admission refusal from a different response path",
    status: 429,
    url: (origin: string) => `${origin}/other`,
  },
  {
    body: rejection(undefined, "saturated"),
    name: "different error code",
    status: 401,
  },
  {
    body: rejection("another_request", "frame_too_large"),
    name: "body-limit refusal for another request",
    status: 413,
  },
  {
    body: rejection(undefined, "protocol_incompatible"),
    name: "protocol refusal on a different HTTP status",
    status: 400,
  },
  { body: rejection(), name: "HTTP success with an error body", status: 200 },
  { body: rejection(), name: "different HTTP rejection status", status: 403 },
  {
    body: rejection("another_request", "frame_invalid"),
    name: "correlated frame refusal",
    status: 400,
  },
  {
    body: rejection(undefined, "frame_invalid"),
    name: "frame refusal on a different HTTP status",
    status: 403,
  },
  { body: success(), name: "uncorrelated success", status: 200 },
  { body: success("another_request"), name: "mismatched success", status: 200 },
  {
    body: success(),
    name: "success body on authentication status",
    status: 401,
  },
  {
    body: rejection(),
    name: "different response authority",
    status: 401,
    url: "http://127.0.0.1:1/api/v1/operations",
  },
  {
    body: rejection(),
    name: "different response path",
    status: 401,
    url: (origin: string) => `${origin}/other`,
  },
] as const;

export const unknownCases: readonly (ResponseCase & {
  readonly name: string;
})[] = [
  { body: "{", name: "malformed JSON", status: 401 },
  {
    body: JSON.stringify({ ...rejection(), protocolVersion: "unsupported" }),
    name: "invalid envelope",
    status: 401,
  },
  {
    body: JSON.stringify(rejection()),
    contentLength: MAX_NODE_API_BODY_BYTES + 1,
    name: "oversized body",
    status: 401,
  },
  {
    body: JSON.stringify(rejection()),
    contentLength: Buffer.byteLength(JSON.stringify(rejection())) + 1,
    name: "truncated body",
    status: 401,
  },
  {
    body: JSON.stringify(rejection()),
    contentType: "text/plain",
    name: "non-JSON response",
    status: 401,
  },
  {
    body: JSON.stringify(rejection()),
    name: "redirected response",
    redirected: true,
    status: 401,
  },
];

const statusResult = {
  accepted: true,
  method: "node.shutdown",
  unexpectedFutureField: 123,
};

// A read that fails to decode ran nothing the client must reconcile: its
// answer is invalid, not unknown. A mutation's stays unknown above.
export const invalidReadCases: readonly (ResponseCase & {
  readonly name: string;
})[] = [
  {
    body: JSON.stringify({
      ...rejection(messageId, "protocol_incompatible"),
      protocolVersion: "maia.protocol/v2",
    }),
    name: "a refusal in another protocol version",
    status: 426,
  },
  {
    body: "Internal Server Error",
    contentType: "text/plain",
    name: "a plain-text server error",
    status: 500,
  },
  { body: "{", name: "malformed JSON", status: 200 },
  {
    body: JSON.stringify({
      ...success(messageId),
      payload: { ok: true, result: statusResult },
    }),
    name: "a result with a field the contract does not hold",
    status: 200,
  },
];

export const uncorrelatedRefusals = [
  {
    code: "frame_too_large",
    message: "The Node API request exceeds its body limit.",
    status: 413,
  },
  {
    code: "protocol_incompatible",
    message:
      "This client speaks protocol maia.protocol/v1alpha1 but this Node serves maia.protocol/v2.",
    status: 426,
  },
] as const;
