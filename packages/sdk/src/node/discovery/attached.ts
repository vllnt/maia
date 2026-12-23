import type {
  InvocationContextShowResult,
  NodeApiConnectionDescriptor,
  SessionInboxAckParameters,
  SessionInboxAckResult,
  SessionInboxCheckParameters,
  SessionInboxCheckResult,
  SessionMessageSendParameters,
  SessionMessageSendResult,
} from "@maiaos/protocol";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";

import type { LocalNodeEffectClient } from "../../client/effect.js";
import { MaiaClientError } from "../../request/index.js";
import { createNodeApiEffectClient } from "../http/index.js";

import {
  acquireInheritedAttachmentCredential,
  encodeInvocationCredential,
  readCredential,
} from "./credential.js";
import { connectNodeApiEffect, newMessageId } from "./discovery.js";
import type { NodeApiEffectDiscoveryOptions } from "./location.js";

/** Reads the credential the Node passed on the inherited attachment channel. */
export const acquireAttachedCredential = (): Effect.Effect<
  Uint8Array,
  unknown
> => acquireInheritedAttachmentCredential();

const attachedCredentialFailure = (error: unknown): MaiaClientError =>
  new MaiaClientError(
    "transport_failure",
    "The inherited Invocation attachment is invalid or unavailable.",
    { cause: error },
  );

/** The invocation-attachment header and a credential read per request. */
export const attachedTransportOptions = <TCredential>(
  descriptor: NodeApiConnectionDescriptor,
  credential: Uint8Array,
  readToken: (read: Effect.Effect<string, unknown>) => TCredential,
) => ({
  credential: readToken(readCredential(descriptor.credentialPath)),
  endpoint: descriptor.endpoint,
  invocationAuthentication: {
    credential: encodeInvocationCredential(credential),
    scheme: "maia.invocation-attachment/v1" as const,
  },
});

/** Attached operations need the inherited descriptor, which the Node passes on Darwin. */
export const requireAttachmentPlatform = (): Effect.Effect<
  void,
  MaiaClientError
> =>
  process.platform === "darwin"
    ? Effect.void
    : Effect.fail(
        new MaiaClientError(
          "transport_failure",
          "Inherited Invocation attachments are unsupported on this platform.",
        ),
      );

/** Options of an attached operation for an Effect program. */
export type AttachedLocalNodeEffectOptions = NodeApiEffectDiscoveryOptions & {
  readonly messageId?: string;
};

const attachedMessageId = (
  prefix: string,
  options: AttachedLocalNodeEffectOptions,
) =>
  options.messageId === undefined
    ? newMessageId(prefix)
    : Effect.succeed(options.messageId);

const withAttachedLocalNodeEffect = <TValue>(
  options: AttachedLocalNodeEffectOptions,
  operation: (
    client: LocalNodeEffectClient,
  ) => Effect.Effect<TValue, MaiaClientError, SecureRandom.SecureRandom>,
): Effect.Effect<TValue, MaiaClientError, SecureRandom.SecureRandom> =>
  Effect.gen(function* () {
    yield* requireAttachmentPlatform();
    const connection = yield* connectNodeApiEffect(options);
    const credential = yield* acquireAttachedCredential().pipe(
      Effect.mapError(attachedCredentialFailure),
    );
    const client = createNodeApiEffectClient(
      attachedTransportOptions(
        connection.descriptor,
        credential,
        (read) => read,
      ),
    );
    return yield* operation(client).pipe(
      Effect.ensuring(Effect.sync(() => credential.fill(0))),
    );
  });

export const showAttachedCurrentContextEffect = (
  options: AttachedLocalNodeEffectOptions = {},
): Effect.Effect<
  InvocationContextShowResult,
  MaiaClientError,
  SecureRandom.SecureRandom
> =>
  withAttachedLocalNodeEffect(options, (client) =>
    attachedMessageId("context_attached", options).pipe(
      Effect.flatMap((messageId) =>
        client.showCurrentContext({}, { messageId }),
      ),
    ),
  );

export const sendAttachedSessionMessageEffect = (
  parameters: SessionMessageSendParameters,
  options: AttachedLocalNodeEffectOptions = {},
): Effect.Effect<
  SessionMessageSendResult,
  MaiaClientError,
  SecureRandom.SecureRandom
> =>
  withAttachedLocalNodeEffect(options, (client) =>
    attachedMessageId("session_message", options).pipe(
      Effect.flatMap((messageId) =>
        client.sendSessionMessage(parameters, { messageId }),
      ),
    ),
  );

export const checkAttachedSessionInboxEffect = (
  parameters: SessionInboxCheckParameters,
  options: AttachedLocalNodeEffectOptions = {},
): Effect.Effect<
  SessionInboxCheckResult,
  MaiaClientError,
  SecureRandom.SecureRandom
> =>
  withAttachedLocalNodeEffect(options, (client) =>
    attachedMessageId("session_inbox_check", options).pipe(
      Effect.flatMap((messageId) =>
        client.checkSessionInbox(parameters, { messageId }),
      ),
    ),
  );

export const acknowledgeAttachedSessionDeliveryEffect = (
  parameters: SessionInboxAckParameters,
  options: AttachedLocalNodeEffectOptions = {},
): Effect.Effect<
  SessionInboxAckResult,
  MaiaClientError,
  SecureRandom.SecureRandom
> =>
  withAttachedLocalNodeEffect(options, (client) =>
    attachedMessageId("session_inbox_ack", options).pipe(
      Effect.flatMap((messageId) =>
        client.acknowledgeSessionDelivery(parameters, { messageId }),
      ),
    ),
  );
