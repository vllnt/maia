import type { DatabaseSync } from "node:sqlite";

import type {
  LocalNodeRequestPayload,
  LocalNodeSuccessResult,
} from "@maiaos/protocol";

/** Installing or updating a vendor CLI belongs here too: this scope owns the vendor CLIs. */
type HarnessChangeMethod =
  `harness.install.${string}` | `harness.update.${string}`;

/** GitHub Connections are their own scope (`github/`), whatever their method names start with. */
export type ConnectionRequest = Exclude<
  Extract<
    LocalNodeRequestPayload,
    { readonly method: `connection.${string}` | HarnessChangeMethod }
  >,
  { readonly method: `connection.github.${string}` }
>;
export type ConnectionMutationRequest = Extract<
  ConnectionRequest,
  {
    readonly method:
      | "connection.capacity.set"
      | "connection.create"
      | "connection.gateway.create"
      | "connection.login.complete"
      | "connection.login.start"
      | "connection.state.set";
  }
>;
export type ConnectionResult = Exclude<
  Extract<
    LocalNodeSuccessResult,
    { readonly method: `connection.${string}` | HarnessChangeMethod }
  >,
  { readonly method: `connection.github.${string}` }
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
): request is ConnectionRequest =>
  request.method.startsWith("connection.") ||
  request.method.startsWith("harness.install.") ||
  request.method.startsWith("harness.update.");

export const CONNECTION_AGGREGATE_TYPE = "connection";
export const nullValue: null = JSON.parse("null");
