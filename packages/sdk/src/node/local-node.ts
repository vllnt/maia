import { createHash, randomBytes } from "node:crypto";

import type {
  InvocationContextShowResult,
  LocalNodeStatusResult,
  NodeApiConnectionDescriptor,
  SessionInboxAckParameters,
  SessionInboxAckResult,
  SessionInboxCheckParameters,
  SessionInboxCheckResult,
  SessionMessageSendParameters,
  SessionMessageSendResult,
} from "@maiaos/protocol";
import * as Crypto from "effect/Crypto";
import * as Effect from "effect/Effect";
import * as PlatformError from "effect/PlatformError";

import type { LocalNodeClient } from "../client/index.js";
import { MaiaClientError } from "../request/index.js";

import {
  acquireAttachedCredential,
  attachedTransportOptions,
  connectDiscoveredNodeApi,
  discoveryFailure,
  newMessageId,
  requireAttachmentPlatform,
} from "./discovery.js";
import { createNodeApiClient, type NodeApiConnection } from "./transport.js";

export type LocalNodeDiscoveryOptions = {
  /**
   * An exact Node origin that replaces the descriptor's: the loopback origin or
   * a private-network reach origin (D-230). Discovery still reads the
   * profile's descriptor and credential, and the Node's identity still has to
   * match. An origin that fails the endpoint schema fails as
   * `endpoint_invalid` before any request. The identity check runs on the
   * first answer, so the bearer has already reached that origin in cleartext
   * (D-238): name an origin you trust. The plain operator bearer is the one
   * credential that leaves loopback; a Session credential, the coordinator mark
   * and an Invocation attachment never do.
   */
  readonly origin?: string;
  /** `coordinator` for an external coordinator's requests (`maia mcp`). */
  readonly principal?: "coordinator";
  readonly profile?: string;
  readonly runtimeRootOverride?: string;
  readonly signal?: AbortSignal;
};

export type NodeApiDiscoveryOptions = LocalNodeDiscoveryOptions;

export type DiscoveredNodeApiConnection = NodeApiConnection & {
  readonly status: LocalNodeStatusResult;
};

export type LocalNodeConnection = DiscoveredNodeApiConnection;

const digestAlgorithms = {
  ["SHA-1"]: "sha1",
  ["SHA-256"]: "sha256",
  ["SHA-384"]: "sha384",
  ["SHA-512"]: "sha512",
} as const;

/** The Crypto service of the Promise facade; Effect callers provide their own. */
const facadeCrypto = Crypto.make({
  digest: (algorithm, data) =>
    Effect.try({
      catch: (cause) =>
        PlatformError.systemError({
          _tag: "Unknown",
          cause,
          description: "Could not compute digest",
          method: "digest",
          module: "Crypto",
        }),
      try: () =>
        Uint8Array.from(
          createHash(digestAlgorithms[algorithm]).update(data).digest(),
        ),
    }),
  randomBytes: (size) => randomBytes(size),
});

const runFacade = <TValue>(
  program: Effect.Effect<TValue, unknown, Crypto.Crypto>,
  signal?: AbortSignal,
): Promise<TValue> =>
  Effect.runPromise(
    Effect.provideService(program, Crypto.Crypto, facadeCrypto),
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
