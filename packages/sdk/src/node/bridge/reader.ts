import {
  type BridgeServerFrame,
  MAX_BRIDGE_FRAME_BYTES,
} from "@maiaos/protocol";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import type { ChildProcessHandle } from "effect/process/ChildProcessSpawner";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import { MaiaClientError } from "../../request/index.js";
import { sessionAttachFrameReader } from "../../session-watch/effect.js";

import {
  decodeServerFrame,
  type FrameLine,
  splitFrameLines,
} from "./frame/index.js";
import {
  acceptHello,
  BridgeError,
  clientError,
  isClientCode,
  outcomeUnknown,
  protocolInvalid,
  type State,
} from "./state.js";

/** `maia-node bridge` exits with this on a frame it does not know: its protocol exit code. */
const BRIDGE_EXIT_PROTOCOL = 65;

/**
 * A bridge built before streams refuses a `subscribe` as an invalid frame and
 * exits 65, so a stream it never answered that ends this way cannot stream
 * and the caller must not retry it.
 */
const streamsUnsupported = (): MaiaClientError =>
  new MaiaClientError(
    "transport_failure",
    "The bridge does not carry Session streams.",
    {
      remoteError: {
        code: "command_not_implemented",
        message:
          "Attaching to a Session on this Node is not implemented: its SSH bridge predates streams. Update the Node, or follow the Session with 'maia session turn wait' and 'maia session turn show --include-content'.",
        retryable: false,
      },
      synthetic: true,
    },
  );

const closedUnderStream = (): MaiaClientError =>
  new MaiaClientError(
    "transport_failure",
    "The Maia Node bridge closed under the Session stream.",
  );

/** A stream the bridge refused or the Node failed: final, so the code stays and the caller does not retry. */
const refusedStream = (code: string): MaiaClientError => {
  if (code === "stream_unsupported") return streamsUnsupported();
  const message = "The bridge could not serve the Session stream.";
  return new MaiaClientError(
    isClientCode(code) ? code : "remote_error",
    message,
    {
      remoteError: { code, message, retryable: false },
      synthetic: true,
    },
  );
};

const streamLost = (): MaiaClientError =>
  new MaiaClientError(
    "transport_failure",
    "The Session stream was lost; reattach after its cursor.",
  );

/** One Node frame to its stream; a reader past the buffer loses the stream, never blocks the bridge. */
const deliver = (
  state: State,
  frame: Extract<BridgeServerFrame, { type: "item" }>,
) => {
  const queue = state.streams.get(frame.messageId);
  if (queue === undefined || state.cancelled.has(frame.messageId))
    return Effect.void;
  state.silent.delete(frame.messageId);
  const parsed = sessionAttachFrameReader.safeParse(frame.frame);
  if (!parsed.success)
    return Queue.fail(
      queue,
      new MaiaClientError(
        "invalid_response",
        "The bridge sent a Session frame that failed validation.",
      ),
    );
  return Queue.offer(queue, parsed.data).pipe(
    Effect.flatMap((accepted) =>
      accepted ? Effect.void : Queue.fail(queue, streamLost()),
    ),
  );
};

/** The bridge ended a stream: how it ends for the reader depends on why. */
export const endStream = (
  state: State,
  frame: Extract<BridgeServerFrame, { type: "end" }>,
) => {
  const queue = state.streams.get(frame.messageId);
  if (queue === undefined) return Effect.void;
  state.streams.delete(frame.messageId);
  state.silent.delete(frame.messageId);
  if (state.cancelled.delete(frame.messageId)) return Effect.void;
  if (frame.reason === "lost") return Queue.fail(queue, streamLost());
  return frame.reason === "failure"
    ? Queue.fail(queue, refusedStream(frame.code))
    : Queue.end(queue);
};

const settle = (state: State, frame: BridgeServerFrame) => {
  if (frame.type === "item") return deliver(state, frame);
  if (frame.type === "end") return endStream(state, frame);
  if (frame.type === "response") {
    const deferred = state.pending.get(String(frame.envelope.correlationId));
    return deferred === undefined
      ? Effect.void
      : Deferred.succeed(deferred, frame.envelope);
  }
  if (frame.type === "failure") {
    const deferred = state.pending.get(frame.messageId);
    return deferred === undefined
      ? Effect.void
      : Deferred.fail(deferred, clientError(frame));
  }
  return Effect.fail(protocolInvalid("The bridge greeted twice."));
};

const onLine = (state: State) => (line: FrameLine) => {
  const frame = line._tag === "Line" ? decodeServerFrame(line.text) : undefined;
  if (frame === undefined) {
    // Before the greeting, this is why the bridge never greeted.
    const invalid = protocolInvalid("The bridge sent an invalid frame.");
    return Deferred.fail(state.hello, invalid).pipe(
      Effect.andThen(Effect.fail(invalid)),
    );
  }
  return Deferred.isDone(state.hello).pipe(
    Effect.flatMap((greeted) =>
      greeted ? settle(state, frame) : acceptHello(state, frame),
    ),
  );
};

/** The bridge's exit code once its output ended, or -1 when it stays up. */
const exitOf = (handle: ChildProcessHandle) =>
  handle.exitCode.pipe(
    Effect.map(Number),
    Effect.timeout("2 seconds"),
    Effect.orElseSucceed(() => -1),
  );

/** Fails every waiting caller once the bridge's output ends. */
const close = (state: State, exitCode: number) =>
  Effect.suspend(() => {
    state.closed = true;
    const waiting = [...state.pending.values()];
    const streaming = [...state.streams.entries()];
    const unsupported = exitCode === BRIDGE_EXIT_PROTOCOL;
    state.pending.clear();
    state.streams.clear();
    return Effect.all(
      [
        ...streaming.map(([messageId, queue]) =>
          Queue.fail(
            queue,
            unsupported && state.silent.has(messageId)
              ? streamsUnsupported()
              : closedUnderStream(),
          ),
        ),
        Deferred.fail(
          state.hello,
          new BridgeError({
            message: "The bridge closed before it greeted.",
            reason: "closed",
          }),
        ),
        ...waiting.map((deferred) => Deferred.fail(deferred, outcomeUnknown())),
      ],
      { discard: true },
    );
  });

export const readFrames = (state: State, handle: ChildProcessHandle) =>
  handle.stdout.pipe(
    splitFrameLines(MAX_BRIDGE_FRAME_BYTES),
    Stream.runForEach((lines) =>
      Effect.forEach(lines, onLine(state), { discard: true }),
    ),
    Effect.ignore,
    Effect.ensuring(
      Effect.suspend(() =>
        state.silent.size > 0 ? exitOf(handle) : Effect.succeed(-1),
      ).pipe(Effect.flatMap((exitCode) => close(state, exitCode))),
    ),
  );
