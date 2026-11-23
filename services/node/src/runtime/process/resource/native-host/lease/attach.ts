import { createHash } from "node:crypto";

import * as NodeSocket from "@effect/platform-node-shared/NodeSocket";
import { Cause, Effect, Exit, Scope, Stream } from "effect";
import type { NonEmptyReadonlyArray } from "effect/Array";
import { Socket } from "effect/socket";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../../errors/index.js";
import { processResourcePolicy } from "../../contract/index.js";
import {
  decodeProcessHostMessage,
  encodeProcessHostMessage,
  PROCESS_HOST_FRAME_HEADER_BYTES,
  processHostMessageType,
} from "../protocol/index.js";

/** The helper's ATTACHED frame: a header and two u64 stream offsets. */
const ATTACHED_FRAME_BYTES = PROCESS_HOST_FRAME_HEADER_BYTES + 16;

/** The name of the helper's control socket; the token alone derives it. */
const leaseSocketPath = (token: Uint8Array): string =>
  `\0maia-process-host/${createHash("sha256").update(token).digest("hex")}`;

const attachError = (
  code: "deadline_exceeded" | "transport_failed",
  message: string,
): NodeRuntimeError => makeNodeRuntimeError(code, message);

const unreachable = (): NodeRuntimeError =>
  attachError(
    "transport_failed",
    "The Maia native process host could not be reached.",
  );

// Every refusal looks the same from outside. The helper closes the connection
// without an answer, so a wrong token, a wrong nonce and an ended lease look
// alike, and this error keeps them alike.
const refused = (): NodeRuntimeError =>
  attachError(
    "transport_failed",
    "The Maia native process host refused the attachment.",
  );

export type NativeProcessHostAttachment = {
  /** The bytes of each stream the helper wrote to earlier connections. */
  readonly offsets: {
    readonly stderrBytes: bigint;
    readonly stdoutBytes: bigint;
  };
  /** What the helper sends from here on: whole frames, from a frame boundary. */
  readonly read: Stream.Stream<Uint8Array, NodeRuntimeError>;
  readonly write: (bytes: Uint8Array) => Effect.Effect<void, NodeRuntimeError>;
};

type Pull = Effect.Effect<
  NonEmptyReadonlyArray<Uint8Array>,
  Socket.SocketError
>;

type Answer = {
  readonly offsets: NativeProcessHostAttachment["offsets"];
  /** Bytes after the ATTACHED frame already belong to the new connection. */
  readonly rest: Buffer;
};

const readAtLeast = (
  pull: Pull,
  buffered: Buffer,
  length: number,
): Effect.Effect<Buffer, Socket.SocketError> =>
  buffered.byteLength >= length
    ? Effect.succeed(buffered)
    : Effect.flatMap(pull, (chunks) =>
        readAtLeast(pull, Buffer.concat([buffered, ...chunks]), length),
      );

/** Accepts an ATTACHED frame for this launch and throws on anything else. */
const decodeAnswer = (buffered: Buffer, nonce: Uint8Array): Answer => {
  const decoded = decodeProcessHostMessage(
    buffered.subarray(0, ATTACHED_FRAME_BYTES),
  );
  if (
    decoded.message.type !== processHostMessageType.attached ||
    !Buffer.from(decoded.nonce).equals(nonce)
  ) {
    throw refused();
  }
  return {
    offsets: decoded.message.body,
    rest: buffered.subarray(ATTACHED_FRAME_BYTES),
  };
};

const readAnswer = (
  pull: Pull,
  nonce: Uint8Array,
): Effect.Effect<Answer, NodeRuntimeError> =>
  readAtLeast(pull, Buffer.alloc(0), ATTACHED_FRAME_BYTES).pipe(
    Effect.mapError(refused),
    Effect.flatMap((buffered) =>
      Effect.try({ catch: refused, try: () => decodeAnswer(buffered, nonce) }),
    ),
  );

const openSocket = Effect.fn("NativeProcessHost.attach.open")(function* (
  token: Uint8Array,
): Effect.fn.Return<
  {
    readonly pull: Pull;
    readonly write: NativeProcessHostAttachment["write"];
  },
  NodeRuntimeError,
  Scope.Scope
> {
  const socket = yield* NodeSocket.makeNet({ path: leaseSocketPath(token) });
  const pull = yield* Socket.readerBytes(socket).pipe(
    Effect.mapError(unreachable),
  );
  const writer = yield* socket.writer;
  return {
    pull,
    write: (bytes) => writer.write(bytes).pipe(Effect.mapError(unreachable)),
  };
});

/** The rest of the answer's chunk first, then what the helper sends next. */
const readFrom = (
  pull: Pull,
  rest: Buffer,
): NativeProcessHostAttachment["read"] => {
  // A closed socket ends the stream the way a helper's closed pipe does.
  const next: Effect.Effect<
    NonEmptyReadonlyArray<Uint8Array>,
    Cause.Done | NodeRuntimeError
  > = pull.pipe(
    Effect.catch(
      (error): Effect.Effect<never, Cause.Done | NodeRuntimeError> =>
        error.reason._tag === "SocketCloseError"
          ? Cause.done()
          : Effect.fail(unreachable()),
    ),
  );
  return Stream.concat(
    rest.byteLength === 0 ? Stream.empty : Stream.make(rest),
    Stream.fromPull(Effect.succeed(next)),
  );
};

const connect = Effect.fn("NativeProcessHost.attach.connect")(function* (
  nonce: Uint8Array,
  token: Uint8Array,
): Effect.fn.Return<
  NativeProcessHostAttachment,
  NodeRuntimeError,
  Scope.Scope
> {
  const request = yield* Effect.try({
    catch: refused,
    try: () =>
      encodeProcessHostMessage(nonce, {
        body: { token },
        type: processHostMessageType.attach,
      }),
  });
  const { pull, write } = yield* openSocket(token);
  yield* write(request);
  const { offsets, rest } = yield* readAnswer(pull, nonce);
  return { offsets, read: readFrom(pull, rest), write };
});

/**
 * Connects to a helper that kept its tree after the Node's connection closed
 * and proves the lease with the token. The helper answers with the bytes of
 * each stream it already wrote; its next frames follow from a frame boundary.
 * It closes the connection without an answer to a wrong token or nonce, and
 * after its lease ran out, so a failure here means nothing attached.
 */
export const attachNativeProcessHost = (input: {
  readonly nonce: Uint8Array;
  readonly token: Uint8Array;
}): Effect.Effect<NativeProcessHostAttachment, NodeRuntimeError, Scope.Scope> =>
  Effect.gen(function* () {
    const parent = yield* Scope.Scope;
    const child = yield* Scope.fork(parent, "sequential");
    return yield* Scope.provide(child)(connect(input.nonce, input.token)).pipe(
      Effect.timeoutOrElse({
        duration: processResourcePolicy.launchAcknowledgementDeadline,
        orElse: () =>
          Effect.fail(
            attachError(
              "deadline_exceeded",
              "The Maia native process host missed its attach deadline.",
            ),
          ),
      }),
      Effect.onExit((exit) =>
        Exit.isFailure(exit) ? Scope.close(child, exit) : Effect.void,
      ),
    );
  });
