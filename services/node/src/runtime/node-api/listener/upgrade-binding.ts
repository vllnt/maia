import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";

import * as NodeWS from "@effect/platform-node-shared/NodeWS";
import {
  NODE_API_OBSERVATION_PATH,
  NODE_API_PANEL_OBSERVATION_PATH,
  NODE_API_WEBSOCKET_CLOSE_CODES,
  NODE_API_WEBSOCKET_PROTOCOL,
} from "@maiaos/protocol";
import { Effect, Option } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../errors/index.js";
import { hasSafeHeaders, singleHeader } from "../http/index.js";
import {
  hasExpectedAuthority,
  hasNoBrowserAuthority,
  type ListenerBind,
  type NodeApiServerInput,
  PAIRING_PREFIX,
  pairingSecret,
  type RequestAdmission,
} from "../http-routes/index.js";
import {
  type NodeApiObservationInput,
  serveNodeApiObservation,
} from "../observation/index.js";
import {
  requestedWebSocketProtocols,
  type takePanelTicket,
} from "../panel/index.js";
import { localNodeCredentialsMatch } from "../request/index.js";

import type { RuntimeServer } from "./lifecycle.js";

export const validateUpgrade = (
  request: IncomingMessage,
  bind: ListenerBind,
): boolean =>
  hasSafeHeaders(request) &&
  hasExpectedAuthority(request, bind) &&
  hasNoBrowserAuthority(request) &&
  request.method === "GET" &&
  request.url === NODE_API_OBSERVATION_PATH &&
  requestedWebSocketProtocols(request).includes(NODE_API_WEBSOCKET_PROTOCOL);

export type UpgradeRequest = {
  readonly head: Buffer;
  readonly request: IncomingMessage;
  readonly socket: Duplex;
};

export type UpgradeResume = (
  effect: Effect.Effect<NodeWS.WebSocket, NodeRuntimeError>,
) => void;

const trackWebSocket = (
  socket: NodeWS.WebSocket,
  webSockets: Set<NodeWS.WebSocket>,
): void => {
  webSockets.add(socket);
  socket.once("close", () => {
    webSockets.delete(socket);
  });
};

export type StreamAdmit = NonNullable<NodeApiObservationInput["admit"]>;

export const observeWebSocket = (
  socket: NodeWS.WebSocket,
  context: UpgradeContext,
  admit: StreamAdmit | undefined,
) => {
  const { input, principalId, role, runtime } = context;
  trackWebSocket(socket, runtime.webSockets);
  return serveNodeApiObservation(socket, {
    ...(admit === undefined ? {} : { admit }),
    ...(input.attach === undefined ? {} : { attach: input.attach }),
    cursorSigningKey: input.cursorSigningKey,
    database: input.database,
    instanceId: input.instanceId,
    localCredential: input.localCredential,
    ...(principalId === undefined ? {} : { principalId }),
    resolvePairedCredential: input.resolvePairedCredential,
    ...(role === undefined ? {} : { role }),
  }).pipe(
    Effect.ensuring(
      Effect.sync(() => {
        runtime.webSockets.delete(socket);
        if (socket.readyState !== NodeWS.WebSocket.CLOSED) socket.terminate();
      }),
    ),
    Effect.withSpan("maia.node.websocket.observation", { root: true }),
  );
};

export type UpgradeContext = {
  readonly admission: RequestAdmission;
  readonly bind: ListenerBind;
  readonly input: NodeApiServerInput;
  /** Whom the socket observes as, when not the operator's bearer: a panel session's own principal. */
  readonly principalId?: string;
  /** A panel socket's pairing role, which decides the streams it opens; absent, the operator's bearer. */
  readonly role?: "operator" | "reader";
  readonly runtime: RuntimeServer;
  /** A panel socket's session: when it ends, the socket closes. */
  readonly sessionEnded?: Effect.Effect<void>;
};

/** Closes the socket when its panel session ends, then lets the observation finish on the close. */
export const closeWhenSessionEnds = (
  observe: Effect.Effect<void>,
  socket: NodeWS.WebSocket,
  sessionEnded: Effect.Effect<void> | undefined,
) =>
  sessionEnded === undefined
    ? observe
    : Effect.raceFirst(
        observe,
        sessionEnded.pipe(
          Effect.andThen(
            Effect.sync(() => {
              socket.close(
                NODE_API_WEBSOCKET_CLOSE_CODES.policyRevoked,
                "policy_revoked",
              );
            }),
          ),
          Effect.andThen(Effect.never),
        ),
      );

export const isPanelUpgrade = (request: IncomingMessage, bind: ListenerBind) =>
  !bind.reach &&
  request.url?.startsWith(`${NODE_API_PANEL_OBSERVATION_PATH}?`) === true;

export const bindPanelTicket = (
  context: UpgradeContext,
  grant: Effect.Success<ReturnType<typeof takePanelTicket>>,
) =>
  Option.map(grant, (value): UpgradeContext => ({
    ...context,
    ...value,
    input: { ...context.input, localCredential: value.localCredential },
  }));

export const pairedUpgradeSecret = (request: IncomingMessage) => {
  const header = singleHeader(request, "authorization") ?? "";
  return header.startsWith(PAIRING_PREFIX)
    ? Effect.map(
        Effect.option(
          pairingSecret(request, header.slice(PAIRING_PREFIX.length)),
        ),
        Option.getOrUndefined,
      )
    : Effect.void;
};

export const bindPairedUpgrade = (
  context: UpgradeContext,
  secret: string,
  resolve: NonNullable<NodeApiObservationInput["resolvePairedCredential"]>,
): UpgradeContext => ({
  ...context,
  input: {
    ...context.input,
    localCredential: "\u0000",
    resolvePairedCredential: (token) =>
      localNodeCredentialsMatch(secret, token)
        ? resolve(token)
        : Effect.fail(
            makeNodeRuntimeError(
              "authentication_failed",
              "Node API pairing authentication failed.",
            ),
          ),
  },
});
