import { createHash } from "node:crypto";

import type * as NodeWS from "@effect/platform-node-shared/NodeWS";
import {
  type EventsWatchSubscribe,
  eventsWatchSubscribeSchema,
  NODE_API_WEBSOCKET_CLOSE_CODES,
  type NodeApiObservationSubscribe,
  nodeApiObservationSubscribeSchema,
  type SessionAttachSubscribe,
  sessionAttachSubscribeSchema,
} from "@maiaos/protocol";
import { Deferred, Effect, Option } from "effect";

import type { NodeRuntimeError } from "../../../errors/index.js";
import { isPanelSecret, panelSessionEnded } from "../../panel/index.js";
import { localNodeCredentialsMatch } from "../../request/index.js";
import { closeSocket } from "../events-watch/index.js";

import type { NodeApiObservationInput } from "./model.js";

/** The first message names the stream: observation or one Session attach. */
export type StreamSubscribe =
  | {
      readonly operationId: "events.watch";
      readonly subscribe: EventsWatchSubscribe;
    }
  | {
      readonly operationId: "observe.events";
      readonly subscribe: NodeApiObservationSubscribe;
    }
  | {
      readonly operationId: "session.attach";
      readonly subscribe: SessionAttachSubscribe;
    };

export type SubscribeResume = (
  effect: Effect.Effect<StreamSubscribe, NodeRuntimeError>,
) => void;

const subscribeOperationId = (value: unknown): unknown =>
  typeof value === "object" && value !== null && "operationId" in value
    ? value.operationId
    : undefined;

export const parseSubscribe = (value: unknown): StreamSubscribe => {
  const operationId = subscribeOperationId(value);
  if (operationId === "session.attach")
    return {
      operationId,
      subscribe: sessionAttachSubscribeSchema.parse(value),
    };
  if (operationId === "events.watch")
    return {
      operationId,
      subscribe: eventsWatchSubscribeSchema.parse(value),
    };
  return {
    operationId: "observe.events",
    subscribe: nodeApiObservationSubscribeSchema.parse(value),
  };
};

export const rawDataBytes = (data: NodeWS.RawData): Buffer => {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.from(data);
};

export const authenticateSubscription = (
  socket: NodeWS.WebSocket,
  input: NodeApiObservationInput,
  subscribe: NodeApiObservationSubscribe,
): Effect.Effect<boolean> =>
  localNodeCredentialsMatch(
    input.localCredential,
    subscribe.authentication.token,
  )
    ? Effect.succeed(true)
    : closeSocket(
        socket,
        NODE_API_WEBSOCKET_CLOSE_CODES.authenticationFailed,
        "authentication_failed",
      ).pipe(Effect.as(false));

/** A paired client's principal: a digest of its credential, so a cursor names the pairing and never the secret. */
const pairedPrincipalId = (token: string) =>
  `principal_paired_${createHash("sha256").update(`paired:${token}`).digest("hex").slice(0, 32)}`;

/**
 * The socket's input as the subscription's token opens it: the operator's
 * bearer or the socket's own credential unchanged, or a paired client's live
 * credential within its role; none for any other token. A panel socket,
 * which holds a role already, never takes another.
 */
export const openedInput = (input: NodeApiObservationInput, token: string) => {
  const resolve = input.resolvePairedCredential;
  if (localNodeCredentialsMatch(input.localCredential, token))
    return Effect.succeed(Option.some(input));
  if (
    input.role !== undefined ||
    resolve === undefined ||
    !isPanelSecret(token)
  )
    return Effect.succeed(Option.none<NodeApiObservationInput>());
  return resolve(token).pipe(
    Effect.map(({ role }) =>
      Option.some<NodeApiObservationInput>({
        ...input,
        localCredential: token,
        principalId: pairedPrincipalId(token),
        role,
      }),
    ),
    Effect.orElseSucceed(() => Option.none<NodeApiObservationInput>()),
  );
};

/** Watches the credential while its admitted stream is running. */
export const untilPairingEnds = (
  stream: Effect.Effect<void>,
  input: NodeApiObservationInput,
  revoked: Deferred.Deferred<boolean>,
) => {
  const resolve = input.resolvePairedCredential;
  if (resolve === undefined) return stream;
  return Effect.scoped(
    panelSessionEnded(
      input.database.observationCommits,
      { resolve },
      input.localCredential,
    ).pipe(
      Effect.andThen(Deferred.succeed(revoked, true)),
      Effect.forkScoped,
      Effect.andThen(stream),
    ),
  );
};

/** Closes the socket of a subscription that opens no stream. */
export const refuse = (
  socket: NodeWS.WebSocket,
  code: number,
  reason: string,
) =>
  Effect.as(
    closeSocket(socket, code, reason),
    Option.none<Effect.Effect<void>>(),
  );
