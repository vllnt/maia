import type * as NodeWS from "@effect/platform-node-shared/NodeWS";
import {
  MAIA_PROTOCOL_VERSION,
  NODE_API_OBSERVATION_PATH,
  NODE_API_OPERATION_PATH,
  NODE_API_SCHEMA_VERSION,
} from "@maiaos/protocol";
import { attachSession } from "@maiaos/sdk/node";
import { Effect, Stream } from "effect";

import { openWebSocket } from "./observation-socket.js";

export const ATTACHED_SESSION = "session_panel_attach";

/** The first thing a socket does next: a frame's kind, or its close code. */
export const nextEvent = (socket: NodeWS.WebSocket) =>
  new Promise<{ readonly close: number } | { readonly frame: string }>(
    (resolve) => {
      socket.once("message", (data) => {
        resolve({
          frame: String(
            (JSON.parse(String(data)) as { readonly kind: unknown }).kind,
          ),
        });
      });
      socket.once("close", (code) => {
        resolve({ close: code });
      });
    },
  );

type Cursor = { readonly epoch: string; readonly sequence: number };

const subscription = (messageId: string, after?: Cursor) =>
  ({
    kind: "subscribe",
    messageId,
    operationId: "session.attach",
    parameters: {
      ...(after === undefined ? {} : { after }),
      sessionId: ATTACHED_SESSION,
    },
    protocolVersion: MAIA_PROTOCOL_VERSION,
    schemaVersion: NODE_API_SCHEMA_VERSION,
  }) as const;

/** Opens the Node API observation socket and asks to attach with `credential` as the subscription's token. */
export const attachWithToken = (origin: string, credential: string) =>
  Effect.promise(async () => {
    const socket = await openWebSocket(origin);
    const event = nextEvent(socket);
    socket.send(
      JSON.stringify({
        ...subscription("attach_paired_01"),
        authentication: { scheme: "maia.node.bearer/v1", token: credential },
      }),
    );
    return { event: await event, socket };
  });

/** One SDK attachment as the paired client, up to its `synchronized` frame. */
export const attachThroughSdk = (
  origin: string,
  credential: string,
  after?: Cursor,
) =>
  Stream.fromAsyncIterable(
    attachSession({
      credential,
      endpoint: {
        observationPath: NODE_API_OBSERVATION_PATH,
        operationPath: NODE_API_OPERATION_PATH,
        origin,
        transport: "http-websocket",
      },
      request: subscription("attach_paired_sdk", after),
    }),
    (cause) => cause,
  ).pipe(
    Stream.takeUntil((frame) => frame.kind === "synchronized"),
    Stream.runCollect,
  );
