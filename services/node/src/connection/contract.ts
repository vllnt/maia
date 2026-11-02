import type { DatabaseSync } from "node:sqlite";

import type {
  LocalNodeRequestPayload,
  LocalNodeSuccessResult,
} from "@maiaos/protocol";

export type ConnectionRequest = Extract<
  LocalNodeRequestPayload,
  { readonly method: `connection.${string}` }
>;
export type ConnectionMutationRequest = Extract<
  ConnectionRequest,
  {
    readonly method:
      | "connection.capacity.set"
      | "connection.create"
      | "connection.gateway.create"
      | "connection.login.start"
      | "connection.state.set";
  }
>;
export type ConnectionResult = Extract<
  LocalNodeSuccessResult,
  { readonly method: `connection.${string}` }
>;
export type ConnectionStoreContext = {
  /** Node-private parent of every Maia-managed account config root. */
  readonly accountsDirectory: string;
  readonly actorId: string;
  readonly database: DatabaseSync;
  readonly defaultAccountSessions?: number;
  readonly newConnectionId: () => string;
  readonly now: string;
};

export const isConnectionRequest = (
  request: LocalNodeRequestPayload,
): request is ConnectionRequest => request.method.startsWith("connection.");

export const CONNECTION_AGGREGATE_TYPE = "connection";
export const nullValue: null = JSON.parse("null");
