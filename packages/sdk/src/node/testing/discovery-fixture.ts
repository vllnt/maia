import { randomBytes } from "node:crypto";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { createServer } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  MAIA_PROTOCOL_VERSION,
  MAX_NODE_API_BODY_BYTES,
  NODE_API_CONNECTION_DESCRIPTOR_VERSION,
  NODE_API_OBSERVATION_PATH,
  NODE_API_OPERATION_PATH,
  NODE_API_SCHEMA_VERSION,
  PROTOCOL_INCOMPATIBLE_ERROR_CODE,
  type ProtocolRequestEnvelope,
} from "@maiaos/protocol";
import { resolveCurrentLocalNodeProfileLocation } from "@maiaos/protocol/node-profile";

import {
  INSTANCE_ID,
  STARTED_AT,
  statusResponse,
} from "../../testing/node-status.js";

/**
 * A private profile directory with a real credential and descriptor, and a
 * loopback HTTP server that answers `node.status`, holds or drops requests.
 */
export const SOCKET_CLOSE_PROOF_MS = 2000;

export type Behavior =
  | "drop"
  | "hold"
  | "incompatible"
  | "legacy-status"
  | "malformed"
  | "oversized"
  | "respond"
  | "saturated"
  | "unauthenticated";

export type CapturedRequest = {
  readonly authorization?: string;
  readonly cookie?: string;
  readonly origin?: string;
  readonly principal?: string;
};

export type HttpFixture = {
  readonly close: () => Promise<void>;
  readonly closed: Promise<boolean>;
  readonly origin: string;
  readonly requests: CapturedRequest[];
  readonly requestsReady: Promise<boolean>;
};

export type DiscoveryFixture = {
  readonly http: HttpFixture;
  readonly root: string;
  readonly token: string;
};

/** The Node's uncorrelated HTTP refusal at its connection limit. */
const saturatedRefusal = JSON.stringify({
  kind: "response",
  messageId: "fixture_node_api_refusal",
  payload: {
    error: {
      code: "saturated",
      message: "The Node API connection limit was reached.",
      retryable: true,
      saturation: "admission",
    },
    ok: false,
  },
  protocolVersion: MAIA_PROTOCOL_VERSION,
});

/** The Node's uncorrelated HTTP refusal of a credential it does not hold. */
const unauthenticatedRefusal = JSON.stringify({
  kind: "response",
  messageId: "fixture_node_api_refusal",
  payload: {
    error: {
      code: "authentication_failed",
      message: "Node API bearer authentication failed.",
      retryable: false,
    },
    ok: false,
  },
  protocolVersion: MAIA_PROTOCOL_VERSION,
});

const statusRequestOf = (body: string) =>
  JSON.parse(body) as ProtocolRequestEnvelope<{
    readonly method?: string;
    readonly parameters?: { readonly hostHealth?: unknown };
  }>;

const requestedHostHealth = ({ payload }: ReturnType<typeof statusRequestOf>) =>
  payload.method === "node.status" && payload.parameters?.hostHealth === true;

export const responseForBody = (body: string): string => {
  const request = statusRequestOf(body);
  return JSON.stringify(
    statusResponse(request.messageId, requestedHostHealth(request)),
  );
};

const legacyStatusRefusal = JSON.stringify({
  kind: "response",
  messageId: "fixture_node_api_refusal",
  payload: {
    error: {
      code: "frame_invalid",
      message: "The Node API request does not match the protocol schema.",
      retryable: false,
    },
    ok: false,
  },
  protocolVersion: MAIA_PROTOCOL_VERSION,
});

/** The Node's correlated refusal of a request whose protocol version it does not serve. */
const incompatibleRefusal = (body: string): string => {
  const request = JSON.parse(body) as ProtocolRequestEnvelope<unknown>;
  return JSON.stringify({
    correlationId: request.messageId,
    kind: "response",
    messageId: "fixture_node_api_refusal",
    payload: {
      error: {
        code: PROTOCOL_INCOMPATIBLE_ERROR_CODE,
        message: "This client speaks a protocol this Node does not serve.",
        retryable: false,
      },
      ok: false,
    },
    protocolVersion: MAIA_PROTOCOL_VERSION,
  });
};

const bodyFor = (behavior: Behavior, requestBody: string): string => {
  if (behavior === "saturated") return saturatedRefusal;
  if (behavior === "unauthenticated") return unauthenticatedRefusal;
  if (behavior === "incompatible") return incompatibleRefusal(requestBody);
  return behavior === "malformed" ? "{" : responseForBody(requestBody);
};

/** The HTTP status of each refusal, as the Node sends it. */
const REFUSAL_STATUS: Partial<Record<Behavior, number>> = {
  incompatible: 426,
  saturated: 429,
  unauthenticated: 401,
};

export const respondToRequest = (
  request: IncomingMessage,
  response: ServerResponse,
  behavior: Exclude<Behavior, "drop" | "hold"> = "respond",
): void => {
  let body = "";
  request.setEncoding("utf8");
  request.on("data", (chunk: string) => {
    body += chunk;
  });
  request.once("end", () => {
    const unsupported =
      behavior === "legacy-status" &&
      requestedHostHealth(statusRequestOf(body));
    const encoded = unsupported ? legacyStatusRefusal : bodyFor(behavior, body);
    response.writeHead(unsupported ? 400 : (REFUSAL_STATUS[behavior] ?? 200), [
      ["cache-control", "no-store"],
      [
        "content-length",
        behavior === "oversized"
          ? String(MAX_NODE_API_BODY_BYTES + 1)
          : String(Buffer.byteLength(encoded)),
      ],
      ["content-type", "application/json"],
    ]);
    response.end(encoded);
  });
};

export const captureRequest = (request: IncomingMessage): CapturedRequest => ({
  ...(request.headers.authorization === undefined
    ? {}
    : { authorization: request.headers.authorization }),
  ...(request.headers.cookie === undefined
    ? {}
    : { cookie: request.headers.cookie }),
  ...(request.headers.origin === undefined
    ? {}
    : { origin: request.headers.origin }),
  ...(typeof request.headers["x-maia-principal"] === "string"
    ? { principal: request.headers["x-maia-principal"] }
    : {}),
});

export const listen = (server: Server, host = "127.0.0.1"): Promise<number> =>
  new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen({ host, port: 0 }, () => {
      server.off("error", reject);
      resolve((server.address() as AddressInfo).port);
    });
  });

export const closeServer = (
  server: Server,
  sockets: Set<Socket>,
): Promise<void> =>
  new Promise((resolve, reject) => {
    sockets.forEach((socket) => socket.destroy());
    server.close((error) => {
      if (error === undefined) resolve();
      else reject(error);
    });
  });

export const startHttpFixture = async (
  behavior: Behavior,
  host = "127.0.0.1",
): Promise<HttpFixture> => {
  const requests: CapturedRequest[] = [];
  const sockets = new Set<Socket>();
  const requestReady = Promise.withResolvers<boolean>();
  const closed = Promise.withResolvers<boolean>();
  const server = createServer((request, response) => {
    requests.push(captureRequest(request));
    requestReady.resolve(true);
    if (behavior === "drop") request.socket.destroy();
    else if (behavior !== "hold") respondToRequest(request, response, behavior);
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.once("close", () => {
      sockets.delete(socket);
      closed.resolve(true);
    });
  });
  const port = await listen(server, host);
  return {
    close: () => closeServer(server, sockets),
    closed: closed.promise,
    origin: `http://${host}:${String(port)}`,
    requests,
    requestsReady: requestReady.promise,
  };
};

export const descriptor = (credentialPath: string, origin: string) => ({
  credentialPath,
  descriptorVersion: NODE_API_CONNECTION_DESCRIPTOR_VERSION,
  endpoint: {
    observationPath: NODE_API_OBSERVATION_PATH,
    operationPath: NODE_API_OPERATION_PATH,
    origin,
    transport: "http-websocket" as const,
  },
  instanceId: INSTANCE_ID,
  kind: "maia.node-api.connection" as const,
  lifecycle: "ready" as const,
  lifecycleOwner: "desktop" as const,
  pid: process.pid,
  profile: "default",
  protocolVersion: MAIA_PROTOCOL_VERSION,
  schemaVersion: NODE_API_SCHEMA_VERSION,
  startedAt: STARTED_AT,
});

export const createDiscoveryFixture = async (
  behavior: Behavior,
): Promise<DiscoveryFixture> => {
  const root = await mkdtemp(join(tmpdir(), "maia-node-api-sdk-"));
  if (process.platform !== "win32") await chmod(root, 0o700);
  const location = resolveCurrentLocalNodeProfileLocation({
    profile: "default",
    runtimeRootOverride: root,
  });
  await mkdir(location.runtimeDirectory, { mode: 0o700 });
  const token = randomBytes(32).toString("base64url");
  await writeFile(location.credentialPath, `${token}\n`, {
    flag: "wx",
    mode: 0o600,
  });
  const http = await startHttpFixture(behavior);
  await writeFile(
    location.connectionDescriptorPath,
    `${JSON.stringify(descriptor(location.credentialPath, http.origin))}\n`,
    { flag: "wx", mode: 0o600 },
  );
  return { http, root, token };
};

export const cleanup = async (fixture: DiscoveryFixture): Promise<void> => {
  await fixture.http.close();
  await rm(fixture.root, { force: true, recursive: true });
};

export const withDeadline = async <TValue>(
  value: Promise<TValue>,
  milliseconds: number,
): Promise<TValue> => {
  const timeout = Promise.withResolvers<never>();
  const timer = setTimeout(() => {
    timeout.reject(new Error("Fixture deadline expired."));
  }, milliseconds);
  try {
    return await Promise.race([value, timeout.promise]);
  } finally {
    clearTimeout(timer);
  }
};
