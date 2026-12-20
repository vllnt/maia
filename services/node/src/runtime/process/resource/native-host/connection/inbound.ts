import { Effect } from "effect";

import type { NodeRuntimeError } from "../../../../errors/index.js";
import {
  isNativeProcessHostInboundMessage,
  type NativeProcessHostState,
} from "../observation/index.js";
import {
  PROCESS_HOST_FRAME_HEADER_BYTES,
  PROCESS_HOST_MAX_PAYLOAD_BYTES,
  ProcessHostFrameParser,
  type ProcessHostMessage,
  processHostMessageType,
} from "../protocol/index.js";
import type { ProcessHostProtocolSequence } from "../sequence/index.js";
import type { TerminalOperations } from "../terminal/index.js";
import {
  type NativeProcessHostOutbound,
  protocolError,
} from "../wire/index.js";

type NativeProcessHostInboundInput = {
  readonly outbound: NativeProcessHostOutbound;
  readonly sequence: ProcessHostProtocolSequence;
  readonly state: NativeProcessHostState;
  readonly terminal: TerminalOperations;
};

/**
 * What the helper sends: decodes its bytes into frames, lets the protocol
 * sequence check each frame, and routes the message to the Terminal request it
 * answers or to the state it reports.
 */
export class NativeProcessHostInbound {
  readonly #outbound: NativeProcessHostOutbound;
  readonly #parser = new ProcessHostFrameParser(
    PROCESS_HOST_FRAME_HEADER_BYTES + PROCESS_HOST_MAX_PAYLOAD_BYTES,
  );
  readonly #sequence: ProcessHostProtocolSequence;
  readonly #state: NativeProcessHostState;
  readonly #terminal: TerminalOperations;

  constructor(input: NativeProcessHostInboundInput) {
    this.#outbound = input.outbound;
    this.#sequence = input.sequence;
    this.#state = input.state;
    this.#terminal = input.terminal;
  }

  // The Node reader owns one lifetime fiber and serializes chunks for this
  // connection. Keep decoding synchronous and reserve the Effect semaphore for
  // competing outbound writers, where write order spans an asynchronous edge.
  readonly acceptChunk = (
    chunk: Uint8Array,
  ): Effect.Effect<void, NodeRuntimeError> =>
    Effect.suspend(() => {
      let frames: readonly Buffer[];
      try {
        frames = Buffer.isBuffer(chunk)
          ? this.#parser.pushOwned(chunk)
          : this.#parser.push(chunk);
      } catch (error) {
        return Effect.fail(protocolError(error));
      }
      if (frames.length === 1) {
        const frame = frames[0];
        return frame === undefined ? Effect.void : this.#acceptFrame(frame);
      }
      return Effect.forEach(frames, (frame) => this.#acceptFrame(frame), {
        discard: true,
      });
    });

  acceptChunkSerialized(chunk: Uint8Array): void {
    try {
      this.#parser.pushOwnedSerialized(
        Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk),
        this.#acceptFrameSerialized,
      );
    } catch (error) {
      throw protocolError(error);
    }
  }

  readonly finishRead = Effect.fn("NativeProcessHostConnection.finishRead")(
    function* (this: NativeProcessHostInbound) {
      yield* Effect.try({
        catch: protocolError,
        try: () => {
          this.#parser.finish();
        },
      });
      if (this.#sequence.state !== "cleaned") {
        return yield* Effect.fail(protocolError());
      }
    },
  );

  #acceptFrame(frame: Buffer): Effect.Effect<void, NodeRuntimeError> {
    let message: ProcessHostMessage;
    try {
      message = this.#sequence.acceptOwned(frame);
    } catch (error) {
      return Effect.fail(protocolError(error));
    }
    if (message.type === processHostMessageType.terminalAcknowledged) {
      return this.#terminal.acknowledge(message.body)
        ? Effect.void
        : Effect.fail(protocolError());
    }
    this.#terminal.failPendingFor(message);
    if (!isNativeProcessHostInboundMessage(message)) {
      return Effect.fail(protocolError());
    }
    if (message.type === processHostMessageType.snapshot) {
      this.#state.appendSnapshot(message.body);
      return Effect.void;
    }
    return this.#state.handle(
      message,
      this.#outbound.sendIfAccepted({
        body: "host_failure",
        type: processHostMessageType.terminate,
      }),
    );
  }

  readonly #acceptFrameSerialized = (frame: Buffer): void => {
    if (frame.readUInt16BE(10) === processHostMessageType.snapshot) {
      this.#state.appendSnapshotPayload(
        this.#sequence.acceptOwnedSnapshotPayload(frame),
      );
      return;
    }
    const message = this.#sequence.acceptOwned(frame);
    if (message.type === processHostMessageType.terminalAcknowledged) {
      if (!this.#terminal.acknowledge(message.body)) throw protocolError();
      return;
    }
    this.#terminal.failPendingFor(message);
    if (!isNativeProcessHostInboundMessage(message)) {
      throw protocolError();
    }
    this.#state.handleSerialized(message);
  };
}
