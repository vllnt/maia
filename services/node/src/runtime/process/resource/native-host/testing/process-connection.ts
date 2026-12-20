import { Effect, Ref, Stream } from "effect";

import type { RegisteredProcessResourceLaunchRequest } from "../../contract/index.js";
import type { NativeProcessHostTransport } from "../bootstrap/index.js";
import { NativeProcessHostConnection } from "../connection/index.js";
import {
  decodeProcessHostMessage,
  PROCESS_HOST_NONCE_BYTES,
  processHostMessageType,
} from "../protocol/index.js";

import {
  handshakeConnection,
  makeConnectionParts,
} from "./connection-handshake.js";
import { terminalRequest } from "./terminal-connection.js";

const { interactiveTerminal: _terminal, ...processBase } = terminalRequest;
export const processRequest: RegisteredProcessResourceLaunchRequest = {
  ...processBase,
  arguments_: [],
  executable: "/bin/cat",
  owner: { commandId: "command_input_frames", kind: "git-inspection" },
  selectedTier: "vouched_runtime",
  streamLimits: {
    maximumDataChunkBytes: 16 * 1024,
    maximumPendingInputBytes: 64 * 1024,
    maximumPendingOutputBytes: 256 * 1024,
  },
};

const recordingTransport = (
  writes: Ref.Ref<readonly Buffer[]>,
): NativeProcessHostTransport => ({
  abortHelper: Effect.void,
  closeInput: Effect.void,
  exit: Effect.never,
  read: Stream.never,
  write: (bytes) =>
    Effect.yieldNow.pipe(
      Effect.andThen(
        Ref.update(writes, (frames) => [...frames, Buffer.from(bytes)]),
      ),
    ),
});

export const makeStartedProcessConnection = Effect.fnUntraced(function* (
  streamLimits: RegisteredProcessResourceLaunchRequest["streamLimits"] = processRequest.streamLimits,
) {
  const request = { ...processRequest, streamLimits };
  const writes = yield* Ref.make<readonly Buffer[]>([]);
  const nonce = Buffer.alloc(PROCESS_HOST_NONCE_BYTES, 91);
  const connection = yield* NativeProcessHostConnection.make({
    ...(yield* makeConnectionParts(streamLimits)),
    nonce,
    releaseAdmission: Effect.void,
    request,
    serializedInbound: false,
    transport: recordingTransport(writes),
  });
  yield* handshakeConnection({ connection, nonce, request, writes });
  const input = connection.standardInput;
  if (input === undefined) return yield* Effect.die("missing input");
  return { input, writes };
});

export const sentInput = (frames: readonly Buffer[]): readonly Buffer[] =>
  frames.flatMap((frame) => {
    const { message } = decodeProcessHostMessage(frame);
    return message.type === processHostMessageType.stdinData
      ? [Buffer.from(message.body)]
      : [];
  });

/** Bytes that differ along the write, so a lost, repeated or moved slice shows. */
export const patterned = (length: number): Buffer =>
  Buffer.from(Array.from({ length }, (_, index) => (index * 31 + 7) % 251));

/** A pending-input budget smaller than a data frame, as the contract allows. */
export const narrowInputLimits = {
  ...processRequest.streamLimits,
  maximumPendingInputBytes: 8 * 1024,
};
