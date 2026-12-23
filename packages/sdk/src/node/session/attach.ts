import {
  MAIA_PROTOCOL_VERSION,
  NODE_API_SCHEMA_VERSION,
  type NodeApiEndpoint,
  type SessionAttachFrame,
} from "@maiaos/protocol";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import type { MaiaClientError } from "../../request/index.js";
import {
  connectDiscoveredNodeApi,
  discoveryFailure,
  newMessageId,
  type NodeApiEffectDiscoveryOptions,
} from "../discovery/index.js";
import { createNodeApiEffectClient } from "../http/index.js";
import {
  makeSessionAttachStream,
  type SessionAttachRequest,
} from "../transport/index.js";

/** Options of a discovered attachment; `messageId` names its subscription. */
export type SessionAttachEffectOptions = NodeApiEffectDiscoveryOptions & {
  readonly messageId?: string;
};

/** The discovered Node's endpoint and credential, after its identity check. */
const discoverAttachment = (options: SessionAttachEffectOptions) =>
  connectDiscoveredNodeApi(options, (descriptor, token) => {
    const client = createNodeApiEffectClient({
      credential: token,
      endpoint: descriptor.endpoint,
    });
    return {
      client: { token },
      status: (messageId) => client.status({ messageId }),
    };
  }).pipe(Effect.mapError(discoveryFailure));

/**
 * One Session's frames from the Node at `endpoint`, as the holder of
 * `credential`: the operator's bearer, or a paired client's credential, which
 * the Node admits within its pairing's role.
 */
export const attachSessionAt =
  (endpoint: NodeApiEndpoint, credential: string) =>
  (
    parameters: SessionAttachRequest["parameters"],
    { messageId }: { readonly messageId: string },
  ): Stream.Stream<SessionAttachFrame, MaiaClientError> =>
    makeSessionAttachStream({
      credential,
      endpoint,
      request: {
        kind: "subscribe",
        messageId,
        operationId: "session.attach",
        parameters,
        protocolVersion: MAIA_PROTOCOL_VERSION,
        schemaVersion: NODE_API_SCHEMA_VERSION,
      },
    });

/**
 * Discovers the profile's Node, proves its identity, then attaches to one
 * Session's item stream. Interruption closes the socket.
 */
export const attachSessionEffect = (
  parameters: SessionAttachRequest["parameters"],
  options: SessionAttachEffectOptions = {},
): Stream.Stream<
  SessionAttachFrame,
  MaiaClientError,
  SecureRandom.SecureRandom
> =>
  Stream.unwrap(
    Effect.gen(function* () {
      const connection = yield* discoverAttachment(options);
      const messageId = options.messageId ?? (yield* newMessageId("attach"));
      return attachSessionAt(
        connection.descriptor.endpoint,
        connection.client.token,
      )(parameters, { messageId });
    }),
  );
