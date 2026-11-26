import {
  NODE_API_PANEL_OBSERVATION_PATH,
  NODE_API_PANEL_OBSERVATION_TICKET_PATH,
  NODE_API_PANEL_TICKET_PARAMETER,
  NODE_API_WEBSOCKET_PROTOCOL,
} from "@maiaos/protocol";
import { Effect, Option, Schema } from "effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";

import {
  makeNodeChangeSource,
  type NodeChangeSource,
} from "../node-changes/effect.js";
import { MaiaClientError } from "../request/index.js";
import type { StreamRelay, StreamRelayEvent } from "../stream/index.js";

import {
  clientLayer,
  failure,
  sessionHeaders,
  withDeadline,
} from "./exchange.js";
import type { BrowserStreamOptions, BrowserWebSocket } from "./options.js";

/** A ticket is 32 bytes in canonical base64url, the Node's one-use secret. */
const ticketSchema = Schema.Struct({
  ticket: Schema.String.check(Schema.isPattern(/^[\w-]{43}$/u)),
});

const UNAUTHORIZED = 401;
const ISSUED = 200;

const ticketRequest = (options: BrowserStreamOptions) =>
  HttpClientRequest.post(
    `${options.origin}${NODE_API_PANEL_OBSERVATION_TICKET_PATH}`,
  ).pipe(
    HttpClientRequest.setHeaders(
      sessionHeaders(Option.fromNullishOr(options.session?.())),
    ),
  );

const decodeTicket = (response: HttpClientResponse.HttpClientResponse) =>
  response.json.pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(ticketSchema)),
    Effect.map(({ ticket }) => ticket),
    Effect.mapError(
      (cause) =>
        new MaiaClientError(
          "invalid_response",
          "The Maia Node observation ticket is invalid.",
          { cause },
        ),
    ),
  );

/** The page's session asks the Node for one ticket; a 401 tells the host the session ended. */
const fetchTicket = (options: BrowserStreamOptions) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const response = yield* client
      .execute(ticketRequest(options))
      .pipe(
        Effect.mapError((cause) =>
          failure("The Maia Node observation ticket request failed.", cause),
        ),
      );
    if (response.status === UNAUTHORIZED) {
      yield* Effect.sync(() => options.onSignedOut?.());
      return yield* Effect.fail(failure("The Maia panel session ended."));
    }
    if (response.status !== ISSUED)
      return yield* Effect.fail(
        failure("The Maia Node refused an observation ticket."),
      );
    return yield* decodeTicket(response);
  }).pipe(
    Effect.scoped,
    withDeadline,
    Effect.provide(clientLayer(options.fetch)),
  );

const platformWebSocket = (
  url: string,
  protocols: readonly string[],
): BrowserWebSocket => new globalThis.WebSocket(url, [...protocols]);

/** The page's own origin with the WebSocket scheme, the panel socket path and the ticket. */
const socketUrl = (origin: string, ticket: string) =>
  `${origin.replace(/^http/u, "ws")}${NODE_API_PANEL_OBSERVATION_PATH}?${NODE_API_PANEL_TICKET_PARAMETER}=${ticket}`;

/**
 * Sends the subscribe frame once the socket opens, relays each text frame
 * and reports one `closed`; cancelling closes the socket and reports nothing.
 */
const wire = (
  socket: BrowserWebSocket,
  subscribe: string,
  onEvent: (event: StreamRelayEvent) => void,
) => {
  let open = true;
  const closed = (reason: string) => {
    if (!open) return;
    open = false;
    onEvent({ kind: "closed", reason });
  };
  socket.addEventListener("open", () => {
    socket.send(subscribe);
  });
  socket.addEventListener("message", ({ data }) => {
    // A binary frame is no Node API frame: it fails the stream as invalid.
    if (open)
      onEvent({ kind: "frame", text: typeof data === "string" ? data : "" });
  });
  socket.addEventListener("close", () => {
    closed("closed");
  });
  socket.addEventListener("error", () => {
    closed("error");
    socket.close();
  });
  return () => {
    open = false;
    socket.close(1000, "client_closed");
  };
};

/**
 * Opens one subscription: a fresh ticket from the page's session, a socket
 * that spends it on the upgrade, then the subscribe frame with the same
 * ticket as its token.
 */
const subscribeOnce = (
  options: BrowserStreamOptions,
  subscribe: object,
  onEvent: (event: StreamRelayEvent) => void,
) =>
  Effect.gen(function* () {
    const ticket = yield* fetchTicket(options);
    const socket = yield* Effect.try({
      catch: (cause) =>
        failure("The Maia Node observation socket could not open.", cause),
      try: () =>
        (options.webSocket ?? platformWebSocket)(
          socketUrl(options.origin, ticket),
          [NODE_API_WEBSOCKET_PROTOCOL],
        ),
    });
    return wire(
      socket,
      JSON.stringify({
        ...subscribe,
        authentication: { scheme: "maia.node.bearer/v1", token: ticket },
      }),
      onEvent,
    );
  });

/**
 * The stream relay of a page a Node serves: each subscription takes its own
 * one-use ticket, so a reconnect always tickets again, and the operator's
 * bearer never reaches the browser. The SDK's stream programs resume over it.
 */
export const createBrowserStreamRelay =
  <TSubscribe extends object>(
    options: BrowserStreamOptions,
  ): StreamRelay<TSubscribe> =>
  (subscribe, onEvent) =>
    Effect.runPromise(subscribeOnce(options, subscribe, onEvent));

/** The browser's `NodeChangeSource`: Node changes and Session items over the panel's observation socket. */
export const createBrowserNodeChangeSource = (
  options: BrowserStreamOptions & {
    /** Fresh message IDs, one per subscription. */
    readonly nextId: (prefix: "request") => Effect.Effect<string>;
  },
): NodeChangeSource =>
  makeNodeChangeSource(
    {
      changes: createBrowserStreamRelay(options),
      session: createBrowserStreamRelay(options),
    },
    options.nextId,
  );
