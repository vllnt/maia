import type { NodeWS } from "@effect/platform-node-shared/NodeSocket";
import {
  MAIA_PROTOCOL_VERSION,
  MAX_NODE_API_OBSERVATION_FRAME_BYTES,
  MAX_SESSION_ATTACH_BATCH_RECORDS,
  NODE_API_OBSERVATION_HEARTBEAT_MS,
  NODE_API_SCHEMA_VERSION,
  NODE_API_WEBSOCKET_CLOSE_CODES,
  type SessionAttachFrame,
  type SessionAttachSubscribe,
  type SessionOpenItem,
  type SessionStreamRecord,
} from "@maiaos/protocol";
import { Duration, Effect, Option, Random } from "effect";

import {
  SESSION_ATTACH_OPEN_TEXT_BYTES,
  type SessionStreamAttachment,
  type SessionStreamHub,
  utf8Suffix,
} from "../../../session/stream/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../errors/index.js";
import { localNodeCredentialsMatch } from "../request/index.js";

import { closeSocket, heartbeatGuard, websocketClosed } from "./socket.js";
import { writeNodeApiObservationText } from "./write.js";

/** The Node's Session item streams, as `session.attach` reads them. */
export type SessionAttachInput = {
  readonly hub: Pick<SessionStreamHub, "attach" | "epoch">;
  readonly sessionExists: (
    sessionId: string,
  ) => Effect.Effect<boolean, NodeRuntimeError>;
};

type AttachStream = {
  readonly correlationId: string;
  readonly socket: NodeWS.WebSocket;
  readonly streamId: string;
};

type FrameBody = Pick<SessionAttachFrame, "data" | "kind" | "terminal">;

// Leaves room for the frame envelope around the records.
const RECORD_FRAME_BUDGET_BYTES = MAX_NODE_API_OBSERVATION_FRAME_BYTES - 4096;

const send = (stream: AttachStream, body: FrameBody) =>
  writeNodeApiObservationText(
    stream.socket,
    JSON.stringify({
      correlationId: stream.correlationId,
      ...body,
      operationId: "session.attach",
      protocolVersion: MAIA_PROTOCOL_VERSION,
      schemaVersion: NODE_API_SCHEMA_VERSION,
      streamId: stream.streamId,
    }),
  );

/** Splits records into frames within the record and byte bounds, in order. */
export const sessionAttachBatches = (
  records: readonly SessionStreamRecord[],
): SessionStreamRecord[][] => {
  const batches: SessionStreamRecord[][] = [];
  let current: SessionStreamRecord[] = [];
  let bytes = 0;
  records.forEach((record) => {
    const size = Buffer.byteLength(JSON.stringify(record), "utf8");
    if (
      current.length > 0 &&
      (current.length >= MAX_SESSION_ATTACH_BATCH_RECORDS ||
        bytes + size > RECORD_FRAME_BUDGET_BYTES)
    ) {
      batches.push(current);
      current = [];
      bytes = 0;
    }
    current.push(record);
    bytes += size;
  });
  if (current.length > 0) batches.push(current);
  return batches;
};

const sendRecords = (
  stream: AttachStream,
  records: readonly SessionStreamRecord[],
) =>
  Effect.forEach(
    sessionAttachBatches(records),
    (batch) =>
      send(stream, {
        data: { records: batch },
        kind: "records",
        terminal: false,
      }),
    { discard: true },
  );

/** Keeps the newest text of each open item within the frame's shared budget. */
export const boundOpenItems = (
  items: readonly SessionOpenItem[],
): SessionOpenItem[] => {
  const budget = Math.floor(
    SESSION_ATTACH_OPEN_TEXT_BYTES / Math.max(1, items.length),
  );
  return items.map((item) => {
    const text = utf8Suffix(item.text, budget);
    return text.length === item.text.length
      ? item
      : { ...item, text, truncated: true };
  });
};

const terminalError = (stream: AttachStream, error: NodeRuntimeError) =>
  websocketClosed(stream.socket)
    ? Effect.void
    : send(stream, {
        data: {
          error: {
            code: error.code,
            message: error.message,
            retryable: error.retryable,
          },
        },
        kind: "error",
        terminal: true,
      }).pipe(
        Effect.ignore,
        Effect.andThen(
          closeSocket(
            stream.socket,
            NODE_API_WEBSOCKET_CLOSE_CODES.protocolInvalid,
            error.code,
          ),
        ),
      );

/** A slow attachment resynchronizes; the producer and other viewers never wait for it. */
const resync = (stream: AttachStream) =>
  send(stream, {
    data: { reason: "backpressure", recovery: "reattach-after-cursor" },
    kind: "resync",
    terminal: true,
  }).pipe(
    Effect.ignore,
    Effect.andThen(
      closeSocket(
        stream.socket,
        NODE_API_WEBSOCKET_CLOSE_CODES.saturated,
        "backpressure",
      ),
    ),
  );

const heartbeat = Duration.millis(NODE_API_OBSERVATION_HEARTBEAT_MS);

type LiveStep = "ended" | { readonly sequence: number };

/** Waits one heartbeat for live records, then sends them or a heartbeat. */
const streamLiveStep = (
  stream: AttachStream,
  attachment: SessionStreamAttachment,
  sequence: number,
): Effect.Effect<LiveStep, NodeRuntimeError> =>
  Effect.result(attachment.take.pipe(Effect.timeoutOption(heartbeat))).pipe(
    Effect.flatMap((next): Effect.Effect<LiveStep, NodeRuntimeError> => {
      if (next._tag === "Failure")
        return next.failure._tag === "SessionAttachOverflow"
          ? resync(stream).pipe(Effect.as("ended" as const))
          : Effect.succeed("ended" as const);
      if (Option.isNone(next.success))
        return send(stream, {
          data: { sequence },
          kind: "heartbeat",
          terminal: false,
        }).pipe(Effect.as({ sequence }));
      const records = next.success.value;
      return sendRecords(stream, records).pipe(
        Effect.as({ sequence: records.at(-1)?.sequence ?? sequence }),
      );
    }),
  );

const streamLive = (
  stream: AttachStream,
  attachment: SessionStreamAttachment,
  sequence: number,
): Effect.Effect<void, NodeRuntimeError> =>
  Effect.suspend(() =>
    streamLiveStep(stream, attachment, sequence).pipe(
      Effect.flatMap((step) =>
        step === "ended"
          ? Effect.void
          : streamLive(stream, attachment, step.sequence),
      ),
    ),
  );

const resumeAfter = (
  subscribe: SessionAttachSubscribe,
  epoch: string,
  position: number,
): number | undefined => {
  const after = subscribe.parameters.after;
  if (after?.epoch !== epoch) return undefined;
  return after.sequence <= position ? after.sequence : undefined;
};

/** Replays or snapshots up to the position, then synchronizes the open items. */
const sendCatchUp = Effect.fn("NodeApiSessionAttach.catchUp")(function* (
  stream: AttachStream,
  input: SessionAttachInput,
  attachment: SessionStreamAttachment & {
    readonly subscribe: SessionAttachSubscribe;
  },
) {
  const position = attachment.position;
  const caught = yield* attachment.catchUp(
    resumeAfter(attachment.subscribe, input.hub.epoch, position.sequence),
  );
  yield* send(stream, {
    data: {
      epoch: input.hub.epoch,
      mode: caught.mode,
      sessionId: attachment.subscribe.parameters.sessionId,
    },
    kind: "attached",
    terminal: false,
  });
  yield* sendRecords(stream, caught.records);
  yield* send(stream, {
    data: {
      openItems: boundOpenItems(position.openItems),
      sequence: position.sequence,
    },
    kind: "synchronized",
    terminal: false,
  });
});

/**
 * Subscribes to the live lane first, then replays from the client's cursor
 * (or sends a bounded snapshot), then `synchronized` with the open items, then
 * every live record after that position.
 */
const runAttachment = Effect.fn("NodeApiSessionAttach.run")(function* (
  stream: AttachStream,
  input: SessionAttachInput,
  subscribe: SessionAttachSubscribe,
) {
  const attachment = yield* input.hub.attach(subscribe.parameters.sessionId);
  yield* sendCatchUp(stream, input, { ...attachment, subscribe });
  yield* Effect.raceFirst(
    streamLive(stream, attachment, attachment.position.sequence),
    heartbeatGuard(stream.socket),
  );
});

const unavailable = () =>
  makeNodeRuntimeError(
    "command_not_implemented",
    "This Node does not stream Session items.",
  );
const missingSession = () =>
  makeNodeRuntimeError("resource_not_found", "The Session does not exist.");

const streamIdentifier = Effect.gen(function* () {
  const parts = yield* Effect.all(
    Array.from({ length: 4 }, () => Random.nextIntBetween(0, 4_294_967_295)),
  );
  return `stream_${parts.map((part) => part.toString(16).padStart(8, "0")).join("")}`;
});

type ServeInput = {
  readonly attach?: SessionAttachInput;
  readonly localCredential: string;
  readonly subscribe: SessionAttachSubscribe;
};

const serveAuthenticated = (stream: AttachStream, input: ServeInput) =>
  Effect.gen(function* () {
    const attach = input.attach;
    if (attach === undefined) return yield* Effect.fail(unavailable());
    const exists = yield* attach.sessionExists(
      input.subscribe.parameters.sessionId,
    );
    if (!exists) return yield* Effect.fail(missingSession());
    yield* Effect.scoped(runAttachment(stream, attach, input.subscribe));
  });

/** Serves one authenticated `session.attach` subscription on an admitted socket. */
export const serveSessionAttach = Effect.fn("NodeApiSessionAttach.serve")(
  function* (socket: NodeWS.WebSocket, input: ServeInput) {
    if (
      !localNodeCredentialsMatch(
        input.localCredential,
        input.subscribe.authentication.token,
      )
    ) {
      yield* closeSocket(
        socket,
        NODE_API_WEBSOCKET_CLOSE_CODES.authenticationFailed,
        "authentication_failed",
      );
      return;
    }
    const stream: AttachStream = {
      correlationId: input.subscribe.messageId,
      socket,
      streamId: yield* streamIdentifier,
    };
    const outcome = yield* Effect.result(serveAuthenticated(stream, input));
    if (outcome._tag === "Failure")
      yield* terminalError(stream, outcome.failure);
  },
);
