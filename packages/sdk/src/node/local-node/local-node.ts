import { randomBytes } from "node:crypto";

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
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";

import type { LocalNodeClient } from "../../client/index.js";
import { MaiaClientError } from "../../request/index.js";
import {
  acquireAttachedCredential,
  attachedTransportOptions,
  connectDiscoveredNodeApi,
  type DiscoveredNodeApiConnection,
  discoveryFailure,
  type LocalNodeDiscoveryOptions,
  newMessageId,
  type NodeApiDiscoveryOptions,
  requireAttachmentPlatform,
} from "../discovery/index.js";
import { createNodeApiClient } from "../transport/index.js";

export type LocalNodeConnection = DiscoveredNodeApiConnection;

/** The secure random service of the Promise facade; Effect callers provide their own. */
const facadeRandom = SecureRandom.make((size) => randomBytes(size));

const runFacade = <TValue>(
  program: Effect.Effect<TValue, unknown, SecureRandom.SecureRandom>,
  signal?: AbortSignal,
): Promise<TValue> =>
  Effect.runPromise(
    Effect.provideService(program, SecureRandom.SecureRandom, facadeRandom),
    signal === undefined ? undefined : { signal },
  );

/** The coordinator mark of discovery options, for the transport they open. */
export const principalOf = (
  options: Pick<NodeApiDiscoveryOptions, "principal">,
): { readonly principal?: "coordinator" } =>
  options.principal === undefined ? {} : { principal: options.principal };

export const connectNodeApi = (
  options: NodeApiDiscoveryOptions = {},
): Promise<DiscoveredNodeApiConnection> =>
  runFacade(
    connectDiscoveredNodeApi(options, (descriptor, token) => {
      const client = createNodeApiClient({
        credential: token,
        endpoint: descriptor.endpoint,
        ...principalOf(options),
      });
      return {
        client,
        status: (messageId) =>
          Effect.tryPromise({
            catch: (error) => error,
            try: (signal) => client.status({ messageId, signal }),
          }),
      };
    }),
    options.signal,
  ).catch((error: unknown) => {
    if (options.signal?.aborted === true) {
      throw new MaiaClientError(
        "cancelled",
        "The Maia Node API discovery was cancelled.",
        { cause: error },
      );
    }
    throw discoveryFailure(error);
  });

export type AttachedLocalNodeOptions = LocalNodeDiscoveryOptions & {
  readonly messageId?: string;
};

export type AttachedCurrentContextOptions = AttachedLocalNodeOptions;

const readAttachedCredential = (
  options: AttachedLocalNodeOptions,
): Promise<Uint8Array> =>
  runFacade(acquireAttachedCredential(), options.signal).catch(
    (error: unknown) => {
      throw new MaiaClientError(
        options.signal?.aborted === true ? "cancelled" : "transport_failure",
        "The inherited Invocation attachment is invalid or unavailable.",
        { cause: error },
      );
    },
  );

const attachedLocalNodeClient = (
  descriptor: NodeApiConnectionDescriptor,
  credential: Uint8Array,
): LocalNodeClient =>
  createNodeApiClient(
    attachedTransportOptions(
      descriptor,
      credential,
      (read) => () => Effect.runPromise(read),
    ),
  );

const attachedRequestOptions = (
  prefix: string,
  options: AttachedLocalNodeOptions,
) =>
  runFacade(
    options.messageId === undefined
      ? newMessageId(prefix)
      : Effect.succeed(options.messageId),
  ).then((messageId) => ({
    messageId,
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  }));

const withAttachedLocalNode = <TValue>(
  options: AttachedLocalNodeOptions,
  operation: (client: LocalNodeClient) => Promise<TValue>,
): Promise<TValue> =>
  runFacade(requireAttachmentPlatform())
    .then(() => connectNodeApi(options))
    .then((connection) =>
      readAttachedCredential(options).then((credential) =>
        operation(
          attachedLocalNodeClient(connection.descriptor, credential),
        ).finally(() => {
          credential.fill(0);
        }),
      ),
    );

export const showAttachedCurrentContext = (
  options: AttachedCurrentContextOptions = {},
): Promise<InvocationContextShowResult> =>
  withAttachedLocalNode(options, (client) =>
    attachedRequestOptions("context_attached", options).then((requestOptions) =>
      client.showCurrentContext({}, requestOptions),
    ),
  );

export const sendAttachedSessionMessage = (
  parameters: SessionMessageSendParameters,
  options: AttachedLocalNodeOptions = {},
): Promise<SessionMessageSendResult> =>
  withAttachedLocalNode(options, (client) =>
    attachedRequestOptions("session_message", options).then((requestOptions) =>
      client.sendSessionMessage(parameters, requestOptions),
    ),
  );

export const checkAttachedSessionInbox = (
  parameters: SessionInboxCheckParameters,
  options: AttachedLocalNodeOptions = {},
): Promise<SessionInboxCheckResult> =>
  withAttachedLocalNode(options, (client) =>
    attachedRequestOptions("session_inbox_check", options).then(
      (requestOptions) => client.checkSessionInbox(parameters, requestOptions),
    ),
  );

export const acknowledgeAttachedSessionDelivery = (
  parameters: SessionInboxAckParameters,
  options: AttachedLocalNodeOptions = {},
): Promise<SessionInboxAckResult> =>
  withAttachedLocalNode(options, (client) =>
    attachedRequestOptions("session_inbox_ack", options).then(
      (requestOptions) =>
        client.acknowledgeSessionDelivery(parameters, requestOptions),
    ),
  );
