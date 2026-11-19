import {
  type LocalNodeStatusResult,
  NODE_API_OBSERVATION_PATH,
  NODE_API_OPERATION_PATH,
  nodeApiLoopbackEndpointSchema,
} from "@maiaos/protocol";
import type * as Crypto from "effect/Crypto";
import * as Effect from "effect/Effect";

import type { LocalNodeEffectClient } from "../client/effect.js";
import { MaiaClientError } from "../request/index.js";

import { newMessageId } from "./discovery.js";
import { createNodeApiEffectClient } from "./http.js";

/**
 * What an executor Session's launch environment hands it: its own
 * credential (`MAIA_SESSION_CREDENTIAL`) and the Node's exact loopback
 * origin (`MAIA_NODE_ORIGIN`). It needs no profile, descriptor or bearer.
 */
export type SessionNodeApiEffectOptions = {
  readonly credential: string;
  readonly origin: string;
};

/** A Node API connection that acts as one Session, within its role. */
export type SessionNodeApiEffectConnection = {
  readonly client: LocalNodeEffectClient;
  readonly status: LocalNodeStatusResult;
};

const invalidOrigin = () =>
  new MaiaClientError(
    "transport_failure",
    "The Maia Node origin of this Session is invalid.",
  );

const sessionEndpoint = (origin: string) =>
  Effect.try({
    catch: invalidOrigin,
    try: () =>
      nodeApiLoopbackEndpointSchema.parse({
        observationPath: NODE_API_OBSERVATION_PATH,
        operationPath: NODE_API_OPERATION_PATH,
        origin,
        transport: "http-websocket",
      }),
  });

/**
 * Connects to the Node as the Session that holds the credential and proves
 * the Node answers with an authenticated `node.status`. The Node admits
 * the operations of the Session's role and refuses the rest.
 */
export const connectSessionNodeApiEffect = (
  options: SessionNodeApiEffectOptions,
): Effect.Effect<
  SessionNodeApiEffectConnection,
  MaiaClientError,
  Crypto.Crypto
> =>
  Effect.gen(function* () {
    const endpoint = yield* sessionEndpoint(options.origin);
    const client = createNodeApiEffectClient({
      authorizationScheme: "session",
      credential: options.credential,
      endpoint,
    });
    const messageId = yield* newMessageId("discovery");
    const status = yield* client.status({ messageId });
    return { client, status };
  });
