import {
  type LocalNodeStatusResult,
  type NodeApiConnectionDescriptor,
  nodeApiEndpointSchema,
} from "@maiaos/protocol";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";

import type { LocalNodeEffectClient } from "../../client/effect.js";
import type { MaiaClientError } from "../../request/index.js";
import { createNodeApiEffectClient } from "../http/index.js";
import type { NodeApiConnection } from "../transport/index.js";

import { readCredential } from "./credential.js";
import {
  readNodeApiDescriptor,
  validateDiscoveredNodeApiDescriptor,
} from "./descriptor.js";
import {
  discoveryFailure,
  failTransport,
  type LocalNodeTransportError,
  makeTransportError,
  transportErrorFromStatusFailure,
} from "./failure.js";
import {
  type NodeApiDiscoveryOptions,
  type NodeApiEffectDiscoveryOptions,
  resolveDiscoveryLocation,
} from "./location.js";

const REQUEST_DEADLINE_MS = 5000;

const validateDiscoveredIdentity = Effect.fn(
  "LocalNodeDiscovery.validateIdentity",
)(function* (
  descriptor: Pick<
    NodeApiConnectionDescriptor,
    "instanceId" | "pid" | "profile" | "startedAt"
  >,
  status: LocalNodeStatusResult,
): Effect.fn.Return<void, LocalNodeTransportError> {
  if (
    status.instanceId !== descriptor.instanceId ||
    status.lifecycle !== "ready" ||
    status.pid !== descriptor.pid ||
    status.profile !== descriptor.profile ||
    status.startedAt !== descriptor.startedAt
  ) {
    return yield* failTransport(
      "discovery_invalid",
      "The discovered Maia local node identity did not match.",
    );
  }
});

const withDiscoveryDeadline = <TConnection, TServices>(
  effect: Effect.Effect<TConnection, LocalNodeTransportError, TServices>,
) =>
  effect.pipe(
    Effect.timeoutOrElse({
      duration: REQUEST_DEADLINE_MS,
      orElse: () =>
        Effect.fail(
          makeTransportError(
            "deadline_exceeded",
            "The Maia local discovery deadline expired.",
          ),
        ),
    }),
  );

/** The descriptor, with the endpoint the caller named when it names one; no request has gone out yet. */
const withRequestedOrigin = (
  descriptor: NodeApiConnectionDescriptor,
  origin: string | undefined,
): Effect.Effect<NodeApiConnectionDescriptor, LocalNodeTransportError> =>
  origin === undefined
    ? Effect.succeed(descriptor)
    : Effect.try({
        catch: () =>
          makeTransportError(
            "endpoint_invalid",
            "The requested Maia Node origin is invalid.",
          ),
        try: () => ({
          ...descriptor,
          endpoint: nodeApiEndpointSchema.parse({
            ...descriptor.endpoint,
            origin,
          }),
        }),
      });

const readDiscoveredNodeApi = Effect.fn("NodeApiDiscovery.read")(function* (
  options: NodeApiDiscoveryOptions,
) {
  const location = yield* resolveDiscoveryLocation(options);
  const descriptor = yield* readNodeApiDescriptor(
    location.connectionDescriptorPath,
  );
  yield* validateDiscoveredNodeApiDescriptor(descriptor, location);
  const token = yield* readCredential(descriptor.credentialPath);
  return {
    descriptor: yield* withRequestedOrigin(descriptor, options.origin),
    token,
  };
});

/** A client of the discovered endpoint and the status request that proves its identity. */
export type DiscoveredNodeApiClient<TClient> = {
  readonly client: TClient;
  readonly status: (
    messageId: string,
  ) => Effect.Effect<LocalNodeStatusResult, unknown>;
};

/** A message identifier from the SecureRandom service: `<prefix>_` and 32 hexadecimal digits. */
export const newMessageId = (
  prefix: string,
): Effect.Effect<string, never, SecureRandom.SecureRandom> =>
  Effect.gen(function* () {
    const crypto = yield* SecureRandom.SecureRandom;
    const uuid = yield* Effect.orDie(crypto.uuidV4());
    return `${prefix}_${uuid.replaceAll("-", "")}`;
  });

/**
 * Discovers the profile's descriptor and credential, opens a client and
 * proves the Node's identity with an authenticated `node.status`.
 */
export const connectDiscoveredNodeApi = <TClient>(
  options: NodeApiDiscoveryOptions,
  open: (
    descriptor: NodeApiConnectionDescriptor,
    token: string,
  ) => DiscoveredNodeApiClient<TClient>,
) =>
  withDiscoveryDeadline(
    Effect.gen(function* () {
      const { descriptor, token } = yield* readDiscoveredNodeApi(options);
      const opened = open(descriptor, token);
      const messageId = yield* newMessageId("discovery");
      const status = yield* opened
        .status(messageId)
        .pipe(Effect.mapError(transportErrorFromStatusFailure));
      yield* validateDiscoveredIdentity(descriptor, status);
      return { client: opened.client, descriptor, status };
    }),
  );

/** A discovered Node API connection whose client operations are Effect values. */
export type DiscoveredNodeApiEffectConnection = {
  readonly client: LocalNodeEffectClient;
  readonly descriptor: NodeApiConnectionDescriptor;
  readonly status: LocalNodeStatusResult;
};

/** Connects to the profile's Node; interruption aborts discovery and its status request. */
export const connectNodeApiEffect = (
  options: NodeApiEffectDiscoveryOptions = {},
): Effect.Effect<
  DiscoveredNodeApiEffectConnection,
  MaiaClientError,
  SecureRandom.SecureRandom
> =>
  connectDiscoveredNodeApi(options, (descriptor, token) => {
    const client = createNodeApiEffectClient({
      credential: token,
      endpoint: descriptor.endpoint,
      ...(options.principal === undefined
        ? {}
        : { principal: options.principal }),
    });
    return { client, status: (messageId) => client.status({ messageId }) };
  }).pipe(Effect.mapError(discoveryFailure));

export type DiscoveredNodeApiConnection = NodeApiConnection & {
  readonly status: LocalNodeStatusResult;
};
