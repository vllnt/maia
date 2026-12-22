import type * as NodeWS from "@effect/platform-node-shared/NodeWS";
import {
  type EventsReadParameters,
  type EventsWatchFrame,
  type EventsWatchSubscribe,
  MAIA_PROTOCOL_VERSION,
  NODE_API_SCHEMA_VERSION,
  NODE_API_WEBSOCKET_CLOSE_CODES,
} from "@maiaos/protocol";
import { Duration, Effect } from "effect";

import type { JournalReader } from "../../../../events/index.js";
import type { ObservationCommitSignal } from "../../../../storage/journal/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
  toProtocolError,
} from "../../../errors/index.js";
import { localNodeCredentialsMatch } from "../../request/index.js";

import { streamIdentifier } from "./attach.js";
import {
  closeSocket,
  heartbeatDeadline,
  heartbeatGuard,
  monotonicMillis,
  websocketClosed,
} from "./socket.js";
import { writeNodeApiObservationText } from "./write.js";

/** The journal an `events.watch` stream reads, and the signal that wakes it. */
export type EventsWatchDatabase = {
  readonly journalReader?: Pick<JournalReader, "readPage">;
  readonly observationCommits: ObservationCommitSignal;
};

type WatchDatabase = Required<EventsWatchDatabase>;

type WatchStream = {
  readonly correlationId: string;
  readonly socket: NodeWS.WebSocket;
  readonly streamId: string;
};

type FrameBody = Pick<EventsWatchFrame, "data" | "kind" | "terminal">;

const send = (stream: WatchStream, body: FrameBody) =>
  writeNodeApiObservationText(
    stream.socket,
    JSON.stringify({
      correlationId: stream.correlationId,
      ...body,
      operationId: "events.watch",
      protocolVersion: MAIA_PROTOCOL_VERSION,
      schemaVersion: NODE_API_SCHEMA_VERSION,
      streamId: stream.streamId,
    }),
  );

const endWith = (
  stream: WatchStream,
  body: FrameBody,
  close: { readonly code: number; readonly reason: string },
) =>
  send(stream, body).pipe(
    Effect.ignore,
    Effect.andThen(closeSocket(stream.socket, close.code, close.reason)),
  );

const terminalError = (stream: WatchStream, error: NodeRuntimeError) =>
  websocketClosed(stream.socket)
    ? Effect.void
    : endWith(
        stream,
        {
          data: { error: toProtocolError(error) },
          kind: "error",
          terminal: true,
        },
        {
          code: NODE_API_WEBSOCKET_CLOSE_CODES.protocolInvalid,
          reason: error.code,
        },
      );

/** What a watcher holds: its socket, the journal and its filter. */
type Lane = {
  readonly database: WatchDatabase;
  readonly parameters: EventsReadParameters;
  readonly stream: WatchStream;
};

/** The cursor to read after, whether the snapshot went out, and when the next heartbeat is due. */
type Watch = {
  readonly announced: boolean;
  readonly heartbeatDueAt: number;
  readonly since: EventsReadParameters["since"];
};

type Read = Effect.Success<
  ReturnType<WatchDatabase["journalReader"]["readPage"]>
>;
type Page = Extract<Read["result"], { readonly status: "ok" }>;

const sendPage = (
  stream: WatchStream,
  page: Page,
  watch: Watch,
): Effect.Effect<void, NodeRuntimeError> =>
  Effect.gen(function* () {
    if (!watch.announced)
      yield* send(stream, {
        data: { head: page.head, oldest: page.oldest },
        kind: "snapshot",
        terminal: false,
      });
    if (page.events.length > 0)
      yield* send(stream, {
        data: { events: page.events, next: page.next },
        kind: "event",
        terminal: false,
      });
  });

const beat = (lane: Lane, page: Page) =>
  send(lane.stream, {
    data: { head: page.head, next: page.next, oldest: page.oldest },
    kind: "heartbeat",
    terminal: false,
  }).pipe(Effect.andThen(heartbeatDeadline));

/**
 * Caught up: wait for the next commit, or send the heartbeat when due.
 * Commits that bring nothing for this filter do not move the deadline.
 */
const idle = (
  lane: Lane,
  watch: Watch,
  wait: { readonly generation: number; readonly page: Page },
) =>
  Effect.gen(function* () {
    const remaining = watch.heartbeatDueAt - (yield* monotonicMillis);
    if (remaining > 0) {
      const woken = yield* lane.database.observationCommits
        .awaitAfter(wait.generation)
        .pipe(Effect.timeoutOption(Duration.millis(remaining)));
      if (woken._tag === "Some") return watch.heartbeatDueAt;
    }
    return yield* beat(lane, wait.page);
  });

/** An empty partial read: no wait, but a due heartbeat still goes out. */
const partial = (lane: Lane, watch: Watch, page: Page) =>
  Effect.gen(function* () {
    if (watch.heartbeatDueAt > (yield* monotonicMillis))
      return watch.heartbeatDueAt;
    return yield* beat(lane, page);
  });

type Reset = Extract<
  Read["result"],
  { readonly status: "cursor_reset_required" }
>;

/** Pruned under a running watcher is a gap; any other mismatch is a reset. */
const endAtReset = (stream: WatchStream, watch: Watch, result: Reset) =>
  endWith(
    stream,
    watch.announced && result.reason === "position_pruned"
      ? {
          data: { next: result.next, reason: "pruned" },
          kind: "gap",
          terminal: true,
        }
      : {
          data: { next: result.next, reason: result.reason },
          kind: "reset",
          terminal: true,
        },
    {
      code: NODE_API_WEBSOCKET_CLOSE_CODES.cursorResetRequired,
      reason: result.reason,
    },
  );

/** A frame moves the deadline; a caught-up wait or a partial read sends a heartbeat when due. */
const nextDeadline = (
  lane: Lane,
  watch: Watch,
  wait: {
    readonly caughtUp: boolean;
    readonly generation: number;
    readonly page: Page;
  },
) => {
  if (wait.page.events.length > 0) return heartbeatDeadline;
  if (wait.caughtUp) return idle(lane, watch, wait);
  return partial(lane, watch, wait.page);
};

/** One turn: read, send, wait if caught up. The next cursor, or `ended`. */
const watchStep = (
  lane: Lane,
  watch: Watch,
): Effect.Effect<"ended" | Watch, NodeRuntimeError> =>
  Effect.gen(function* () {
    // Read the generation first: a commit the read misses then ends the wait.
    const generation = yield* lane.database.observationCommits.generation;
    const { caughtUp, result } = yield* lane.database.journalReader.readPage({
      ...lane.parameters,
      ...(watch.since === undefined ? {} : { since: watch.since }),
    });
    if (result.status === "invalid_cursor")
      return yield* Effect.fail(
        makeNodeRuntimeError("frame_invalid", "The event cursor is invalid."),
      );
    if (result.status === "cursor_reset_required")
      return yield* endAtReset(lane.stream, watch, result).pipe(
        Effect.as("ended" as const),
      );
    yield* sendPage(lane.stream, result, watch);
    if (websocketClosed(lane.stream.socket)) return "ended" as const;
    const heartbeatDueAt = yield* nextDeadline(lane, watch, {
      caughtUp,
      generation,
      page: result,
    });
    return { announced: true, heartbeatDueAt, since: result.next };
  });

// A turn returns before the next starts, so a long watch holds no earlier page.
const watchLoop = (
  lane: Lane,
  watch: Watch,
): Effect.Effect<void, NodeRuntimeError> =>
  Effect.suspend(() =>
    watchStep(lane, watch).pipe(
      Effect.flatMap((next) =>
        next === "ended" ? Effect.void : watchLoop(lane, next),
      ),
    ),
  );

const unavailable = () =>
  makeNodeRuntimeError(
    "command_not_implemented",
    "This Node does not stream events.",
  );

const authenticated = Effect.fn("NodeApiEventsWatch.run")(function* (
  stream: WatchStream,
  { journalReader, observationCommits }: EventsWatchDatabase,
  parameters: EventsReadParameters,
) {
  if (journalReader === undefined) return yield* Effect.fail(unavailable());
  const lane = {
    database: { journalReader, observationCommits },
    parameters,
    stream,
  };
  const heartbeatDueAt = yield* heartbeatDeadline;
  yield* Effect.raceFirst(
    watchLoop(lane, {
      announced: false,
      heartbeatDueAt,
      since: parameters.since,
    }),
    heartbeatGuard(stream.socket),
  );
});

const authenticationFailed = (socket: NodeWS.WebSocket) =>
  closeSocket(
    socket,
    NODE_API_WEBSOCKET_CLOSE_CODES.authenticationFailed,
    "authentication_failed",
  );

type ServeInput = {
  readonly database: EventsWatchDatabase;
  readonly localCredential: string;
  readonly subscribe: EventsWatchSubscribe;
};

/** Serves one authenticated `events.watch` subscription on an admitted socket. */
export const serveEventsWatch = Effect.fn("NodeApiEventsWatch.serve")(
  function* (socket: NodeWS.WebSocket, input: ServeInput) {
    const { database, localCredential, subscribe } = input;
    if (
      !localNodeCredentialsMatch(
        localCredential,
        subscribe.authentication.token,
      )
    )
      return yield* authenticationFailed(socket);
    const stream: WatchStream = {
      correlationId: subscribe.messageId,
      socket,
      streamId: yield* streamIdentifier,
    };
    const outcome = yield* Effect.result(
      authenticated(stream, database, subscribe.parameters),
    );
    if (outcome._tag === "Failure")
      yield* terminalError(stream, outcome.failure);
  },
);
