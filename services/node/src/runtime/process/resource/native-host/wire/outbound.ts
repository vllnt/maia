import { Effect, Semaphore } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../../errors/index.js";
import type { RegisteredProcessResourceLaunchRequest } from "../../contract/index.js";
import type { NativeProcessHostTransport } from "../bootstrap/index.js";
import {
  encodeProcessHostMessage,
  type ProcessHostMessage,
  processHostMessageType,
} from "../protocol/index.js";
import type { ProcessHostProtocolSequence } from "../sequence/index.js";

import { protocolError } from "./errors.js";

const inputFrames = (
  bytes: Uint8Array,
  maximumBytes: number,
): readonly Buffer[] =>
  Array.from(
    { length: Math.ceil(bytes.byteLength / maximumBytes) },
    (_, index) =>
      Buffer.from(
        bytes.subarray(index * maximumBytes, (index + 1) * maximumBytes),
      ),
  );

type NativeProcessHostOutboundInput = {
  readonly inputAdmission: Semaphore.Semaphore;
  readonly nonce: Uint8Array;
  readonly protocolAdmission: Semaphore.Semaphore;
  readonly request: RegisteredProcessResourceLaunchRequest;
  readonly sequence: ProcessHostProtocolSequence;
  readonly transport: Pick<NativeProcessHostTransport, "write">;
};

/**
 * Everything the Node sends to the helper. The protocol sequence must take each
 * frame before the transport writes it, and one admission orders those steps
 * across writers.
 */
export class NativeProcessHostOutbound {
  readonly #inputAdmission: Semaphore.Semaphore;
  /** One write's frames go out together, before another write's. */
  readonly #inputOrder: Semaphore.Semaphore;
  readonly #nonce: Uint8Array;
  readonly #protocolAdmission: Semaphore.Semaphore;
  readonly #request: RegisteredProcessResourceLaunchRequest;
  readonly #sequence: ProcessHostProtocolSequence;
  readonly #transport: Pick<NativeProcessHostTransport, "write">;

  private constructor(
    input: NativeProcessHostOutboundInput,
    inputOrder: Semaphore.Semaphore,
  ) {
    this.#inputAdmission = input.inputAdmission;
    this.#inputOrder = inputOrder;
    this.#nonce = input.nonce;
    this.#protocolAdmission = input.protocolAdmission;
    this.#request = input.request;
    this.#sequence = input.sequence;
    this.#transport = input.transport;
  }

  static readonly make = (input: NativeProcessHostOutboundInput) =>
    Semaphore.make(1).pipe(
      Effect.map(
        (inputOrder) => new NativeProcessHostOutbound(input, inputOrder),
      ),
    );

  /** Runs one step of the protocol that must not interleave with another writer's. */
  exclusive<TValue, TError, TContext>(
    effect: Effect.Effect<TValue, TError, TContext>,
  ): Effect.Effect<TValue, TError, TContext> {
    return this.#protocolAdmission.withPermit(effect);
  }

  encode(message: ProcessHostMessage): Effect.Effect<Buffer, NodeRuntimeError> {
    return Effect.try({
      catch: protocolError,
      try: () => encodeProcessHostMessage(this.#nonce, message),
    });
  }

  /** Takes a frame into the protocol sequence, which refuses one out of order. */
  accept(frame: Buffer): Effect.Effect<void, NodeRuntimeError> {
    return Effect.try({
      catch: protocolError,
      try: () => {
        this.#sequence.acceptOwned(frame);
      },
    });
  }

  write(frame: Buffer): Effect.Effect<void, NodeRuntimeError> {
    return this.#transport.write(frame);
  }

  send(message: ProcessHostMessage): Effect.Effect<void, NodeRuntimeError> {
    return this.exclusive(
      Effect.gen({ self: this }, function* () {
        const frame = yield* this.encode(message);
        yield* this.accept(frame);
        yield* this.write(frame);
      }),
    );
  }

  sendIfAccepted(
    message: ProcessHostMessage,
  ): Effect.Effect<boolean, NodeRuntimeError> {
    return this.exclusive(
      Effect.gen({ self: this }, function* () {
        if (!this.#sequence.can(message.type)) return false;
        const frame = yield* this.encode(message);
        yield* this.accept(frame);
        yield* this.write(frame);
        return true;
      }),
    );
  }

  readonly writeInput = Effect.fn("NativeProcessHostConnection.writeInput")(
    function* (
      this: NativeProcessHostOutbound,
      bytes: Uint8Array,
    ): Effect.fn.Return<void, NodeRuntimeError> {
      // An empty write sends nothing: a stdinData frame is never empty.
      if (bytes.byteLength === 0) return;
      // A frame takes admission for all its bytes, so it never outgrows the
      // pending-input budget, which may be smaller than a data frame.
      const { maximumDataChunkBytes, maximumPendingInputBytes } =
        this.#request.streamLimits;
      const frames = inputFrames(
        bytes,
        Math.min(maximumDataChunkBytes, maximumPendingInputBytes),
      );
      yield* this.#inputOrder.withPermit(
        Effect.forEach(frames, (frame) => this.#writeInputFrame(frame), {
          discard: true,
        }),
      );
    },
  );

  #writeInputFrame(frame: Buffer): Effect.Effect<void, NodeRuntimeError> {
    return Effect.gen({ self: this }, function* () {
      const admitted = yield* this.#inputAdmission.takeIfAvailable(
        frame.byteLength,
      );
      if (!admitted) {
        return yield* Effect.fail(
          makeNodeRuntimeError(
            "saturated",
            "The Maia native process-host input buffer is saturated.",
          ),
        );
      }
      yield* this.send({
        body: frame,
        type: processHostMessageType.stdinData,
      }).pipe(
        Effect.ensuring(
          this.#inputAdmission.release(frame.byteLength).pipe(Effect.asVoid),
        ),
      );
    });
  }
}
