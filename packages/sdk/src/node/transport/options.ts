import type {
  NodeApiConnectionDescriptor,
  NodeApiEndpoint,
  NodeApiObservationSubscribe,
  SessionAttachSubscribe,
} from "@maiaos/protocol";

import type { LocalNodeClient } from "../../client/index.js";
import type { NodeApiCredential } from "../http/index.js";

export type WebSocketEvent = { readonly data?: unknown };

export type WebSocketCloseEvent = {
  readonly code?: number;
  readonly reason?: string;
};

export type WebSocketLike = {
  readonly addEventListener: (
    type: "close" | "error" | "message" | "open",
    listener: (event: WebSocketCloseEvent | WebSocketEvent) => void,
  ) => void;
  readonly close: (code?: number, reason?: string) => void;
  readonly readyState?: number;
  readonly removeEventListener: (
    type: "close" | "error" | "message" | "open",
    listener: (event: WebSocketCloseEvent | WebSocketEvent) => void,
  ) => void;
  readonly send: (data: string) => void;
};

export type WebSocketFactory = (
  url: string,
  protocols: readonly string[],
) => WebSocketLike;

export type NodeApiConnection = {
  readonly client: LocalNodeClient;
  readonly descriptor: NodeApiConnectionDescriptor;
};

export type NodeApiObservationRequest = Omit<
  NodeApiObservationSubscribe,
  "authentication"
>;

export type NodeApiObservationOptions = {
  readonly credential: NodeApiCredential;
  readonly endpoint: NodeApiEndpoint;
  readonly signal?: AbortSignal;
  readonly subscribe: NodeApiObservationRequest;
  readonly webSocketFactory?: WebSocketFactory;
};

/** One `session.attach` subscription; the SDK adds the authentication. */
export type SessionAttachRequest = Omit<
  SessionAttachSubscribe,
  "authentication"
>;

export type SessionAttachOptions = Omit<
  NodeApiObservationOptions,
  "subscribe"
> & {
  readonly request: SessionAttachRequest;
};
