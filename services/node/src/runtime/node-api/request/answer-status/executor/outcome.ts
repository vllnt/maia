import {
  type LocalNodeRequestChannel,
  type LocalNodeRequestEnvelope,
  type LocalNodeResponseEnvelope,
  MAIA_PROTOCOL_VERSION,
} from "@maiaos/protocol";
import type { Effect } from "effect";

import type {
  NodeRuntimeError,
  NodeRuntimeErrorCode,
} from "../../../../errors/index.js";

export type LocalNodeRequestOutcome = {
  readonly mutation?: boolean;
  readonly rejected?: NodeRuntimeErrorCode;
  readonly response: LocalNodeResponseEnvelope;
  readonly stop: boolean;
};

export type LocalNodeRequestExecutor = (
  ...input: [
    request: LocalNodeRequestEnvelope,
    token: string,
    invocationCredential?: Uint8Array,
    channel?: LocalNodeRequestChannel,
  ]
) => Effect.Effect<LocalNodeRequestOutcome, NodeRuntimeError>;

export type CompatibleNodeRequestExecutor = (
  ...input: [
    request: LocalNodeRequestEnvelope,
    token: string,
    invocationCredential?: string | Uint8Array,
    channel?: LocalNodeRequestChannel,
  ]
) => Effect.Effect<LocalNodeRequestOutcome, NodeRuntimeError>;

/**
 * A response in the protocol version the client spoke, not the Node's current
 * one: a client on an older supported version decodes the versions of its own
 * window, so an answer in the newer one would fail as an invalid response.
 */
export const answeredIn = <
  TResponse extends { readonly protocolVersion: string },
>(
  response: TResponse,
  protocolVersion: string,
): Omit<TResponse, "protocolVersion"> & {
  readonly protocolVersion: string;
} => ({
  ...response,
  protocolVersion,
});

/** A body on a served version, read as the current protocol: its payload grammar is the current one until a version differs. */
export const asCurrentProtocol = (body: unknown): unknown =>
  typeof body === "object" && body !== null
    ? { ...body, protocolVersion: MAIA_PROTOCOL_VERSION }
    : body;
