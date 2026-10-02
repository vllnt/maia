import { Buffer } from "node:buffer";
import { randomBytes } from "node:crypto";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo, Socket } from "node:net";

import { MAIA_PROTOCOL_VERSION } from "@maiaos/sdk";

import { NODE_STATUS } from "./node-status.js";
import type { ScriptedAnswer } from "./scripted-node.js";

/** One request a loopback Node received: its Authorization header and method. */
export type SessionNodeRequest = {
  readonly authorization?: string;
  readonly method?: string;
};

export type SessionNode = {
  readonly close: () => Promise<void>;
  readonly origin: string;
  readonly requests: SessionNodeRequest[];
};

/** A credential shaped like the 32 random bytes a Node mints per launch. */
export const sessionCredential = (): string =>
  randomBytes(32).toString("base64url");

const methodOf = (body: string): string | undefined => {
  const envelope: unknown = JSON.parse(body);
  if (typeof envelope !== "object" || envelope === null) return undefined;
  const payload = "payload" in envelope ? envelope.payload : undefined;
  return typeof payload === "object" &&
    payload !== null &&
    "method" in payload &&
    typeof payload.method === "string"
    ? payload.method
    : undefined;
};

const messageIdOf = (body: string): unknown => {
  const envelope: unknown = JSON.parse(body);
  return typeof envelope === "object" &&
    envelope !== null &&
    "messageId" in envelope
    ? envelope.messageId
    : undefined;
};

type Answer = (method: string | undefined) => ScriptedAnswer;

/** The Node's response envelope to one request body. */
const responseTo = (body: string, answer: Answer): string => {
  const method = methodOf(body);
  return JSON.stringify({
    correlationId: messageIdOf(body),
    kind: "response",
    messageId: "response_session_node",
    payload:
      method === "node.status"
        ? { ok: true, result: NODE_STATUS }
        : answer(method),
    protocolVersion: MAIA_PROTOCOL_VERSION,
  });
};

const handle =
  (answer: Answer, requests: SessionNodeRequest[]) =>
  (request: IncomingMessage, response: ServerResponse): void => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk: string) => {
      body += chunk;
    });
    request.once("end", () => {
      const method = methodOf(body);
      const { authorization } = request.headers;
      requests.push({
        ...(authorization === undefined ? {} : { authorization }),
        ...(method === undefined ? {} : { method }),
      });
      const encoded = responseTo(body, answer);
      response.writeHead(200, [
        ["cache-control", "no-store"],
        ["content-length", String(Buffer.byteLength(encoded))],
        ["content-type", "application/json"],
      ]);
      response.end(encoded);
    });
  };

const listen = (server: Server): Promise<number> =>
  new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen({ host: "127.0.0.1", port: 0 }, () => {
      server.off("error", reject);
      resolve((server.address() as AddressInfo).port);
    });
  });

const closeServer = (server: Server, sockets: Set<Socket>): Promise<void> =>
  new Promise((resolve, reject) => {
    sockets.forEach((socket) => socket.destroy());
    server.close((error) => {
      if (error === undefined) resolve();
      else reject(error);
    });
  });

/**
 * A real loopback HTTP Node that records each request's Authorization
 * header and method, answers `node.status` with NODE_STATUS and every other
 * method with `answer(method)`.
 */
export const startSessionNode = async (
  answer: Answer,
): Promise<SessionNode> => {
  const requests: SessionNodeRequest[] = [];
  const sockets = new Set<Socket>();
  const server = createServer(handle(answer, requests));
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  const port = await listen(server);
  return {
    close: () => closeServer(server, sockets),
    origin: `http://127.0.0.1:${String(port)}`,
    requests,
  };
};
