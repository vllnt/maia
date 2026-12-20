import { Deferred, Effect, type FiberSet, type Semaphore } from "effect";

import type { NodeRuntimeError } from "../../../../errors/index.js";
import {
  type ManagedTerminalControl,
  type ProcessCleanupOutcome,
  processResourcePolicy,
  type RegisteredProcessResourceLaunchRequest,
} from "../../contract/index.js";
import type { NativeProcessHostTransport } from "../bootstrap/index.js";
import { cleanupOutcome } from "../observation/index.js";
import {
  type ProcessHostMessage,
  processHostMessageType,
  type ProcessHostTerminalAcknowledgement,
} from "../protocol/index.js";
import {
  type NativeProcessHostOutbound,
  protocolError,
} from "../wire/index.js";

import { terminalInputSaturated, terminalOutcomeUnknown } from "./errors.js";
import { TerminalFence } from "./fence.js";
import { type PendingAcknowledgement, PendingTerminal } from "./pending.js";

type TerminalRequest = Extract<
  ProcessHostMessage,
  {
    readonly type:
      | typeof processHostMessageType.terminalClose
      | typeof processHostMessageType.terminalResize
      | typeof processHostMessageType.terminalSignal
      | typeof processHostMessageType.terminalWrite;
  }
>;

const copyInputChunk = (
  chunk: Uint8Array,
  maximumBytes: number,
): Effect.Effect<Buffer, NodeRuntimeError> =>
  chunk.byteLength === 0 || chunk.byteLength > maximumBytes
    ? Effect.fail(protocolError())
    : Effect.succeed(Buffer.from(chunk));

const terminalOperationDeadline = (message: TerminalRequest) =>
  message.type === processHostMessageType.terminalClose
    ? processResourcePolicy.terminalCloseAcknowledgementDeadline
    : processResourcePolicy.terminalAcknowledgementDeadline;

const cleanupMatches = (
  observed: ProcessCleanupOutcome,
  acknowledged: ProcessCleanupOutcome,
): boolean =>
  observed.state === acknowledged.state &&
  (observed.state === "unknown"
    ? acknowledged.state === "unknown" &&
      observed.reason === acknowledged.reason
    : acknowledged.state === "clean" && observed.proof === acknowledged.proof);

type TerminalOperationsInput = {
  readonly cleanup: Effect.Effect<ProcessCleanupOutcome, NodeRuntimeError>;
  readonly fibers: FiberSet.FiberSet;
  readonly inputAdmission: Semaphore.Semaphore;
  /** Whether this Node left the tree to the helper, which then keeps it. */
  readonly leaseKept: () => boolean;
  readonly outbound: NativeProcessHostOutbound;
  readonly request: RegisteredProcessResourceLaunchRequest;
  readonly terminalAdmission: Semaphore.Semaphore;
  readonly transport: Pick<
    NativeProcessHostTransport,
    "abortHelper" | "closeInput"
  >;
};

/**
 * The requests a connection sends for its Terminal. Each takes the one pending
 * slot, waits for its acknowledgement, and fences the Terminal's authority when
 * the acknowledgement is unknown, so no request is ever replayed.
 */
export class TerminalOperations {
  readonly #cleanup: Effect.Effect<ProcessCleanupOutcome, NodeRuntimeError>;
  readonly #fence: TerminalFence;
  readonly #inputAdmission: Semaphore.Semaphore;
  readonly #outbound: NativeProcessHostOutbound;
  readonly #pending: PendingTerminal;
  readonly #request: RegisteredProcessResourceLaunchRequest;
  readonly #terminalAdmission: Semaphore.Semaphore;

  private constructor(
    input: TerminalOperationsInput,
    pending: PendingTerminal,
    fence: TerminalFence,
  ) {
    this.#cleanup = input.cleanup;
    this.#fence = fence;
    this.#inputAdmission = input.inputAdmission;
    this.#outbound = input.outbound;
    this.#pending = pending;
    this.#request = input.request;
    this.#terminalAdmission = input.terminalAdmission;
  }

  static readonly make = (input: TerminalOperationsInput) =>
    Effect.gen(function* () {
      const pending = new PendingTerminal();
      const fence = yield* TerminalFence.make({
        cleanup: input.cleanup,
        fibers: input.fibers,
        leaseKept: input.leaseKept,
        pending,
        transport: input.transport,
      });
      return new TerminalOperations(input, pending, fence);
    });

  /** Ends the Terminal's authority; every request after it fails as unknown. */
  fence(): Effect.Effect<void> {
    return this.#fence.fence();
  }

  /** Answers the pending request; false when no request awaits an answer. */
  acknowledge(acknowledgement: ProcessHostTerminalAcknowledgement): boolean {
    return this.#pending.complete(acknowledgement);
  }

  /** A helper that reported its end will answer no request. */
  failPendingFor(message: ProcessHostMessage): void {
    if (
      message.type === processHostMessageType.cleanup ||
      message.type === processHostMessageType.failed
    ) {
      this.#pending.fail(terminalOutcomeUnknown());
    }
  }

  readonly close = Effect.fn("NativeProcessHostConnection.closeTerminal")(
    function* (
      this: TerminalOperations,
      body: Extract<
        TerminalRequest,
        { readonly type: typeof processHostMessageType.terminalClose }
      >["body"],
    ) {
      const acknowledgement = yield* this.#operation({
        body,
        type: processHostMessageType.terminalClose,
      });
      if (acknowledgement.operation !== "close") {
        return yield* Effect.fail(protocolError());
      }
      const acknowledgedCleanup = cleanupOutcome(acknowledgement.cleanup);
      const observedCleanup = yield* this.#observeCleanup();
      if (!cleanupMatches(observedCleanup, acknowledgedCleanup)) {
        yield* this.fence();
        return yield* Effect.fail(terminalOutcomeUnknown());
      }
      return {
        ...acknowledgement,
        cleanup: observedCleanup,
      };
    },
  );

  readonly #observeCleanup = Effect.fn(
    "NativeProcessHostConnection.observeTerminalCleanup",
  )(function* (this: TerminalOperations) {
    return yield* this.#cleanup.pipe(
      Effect.timeoutOrElse({
        duration: processResourcePolicy.terminalCloseAcknowledgementDeadline,
        orElse: () => Effect.fail(terminalOutcomeUnknown()),
      }),
      Effect.catch((error) =>
        this.fence().pipe(Effect.andThen(Effect.fail(error))),
      ),
      Effect.onInterrupt(() => this.fence()),
    );
  });

  readonly resize = Effect.fn("NativeProcessHostConnection.resizeTerminal")(
    function* (
      this: TerminalOperations,
      body: Extract<
        TerminalRequest,
        { readonly type: typeof processHostMessageType.terminalResize }
      >["body"],
    ) {
      const acknowledgement = yield* this.#operation({
        body,
        type: processHostMessageType.terminalResize,
      });
      return acknowledgement.operation === "resize"
        ? acknowledgement
        : yield* Effect.fail(protocolError());
    },
  );

  readonly signal = Effect.fn("NativeProcessHostConnection.signalTerminal")(
    function* (
      this: TerminalOperations,
      body: Extract<
        TerminalRequest,
        { readonly type: typeof processHostMessageType.terminalSignal }
      >["body"],
    ) {
      const acknowledgement = yield* this.#operation({
        body,
        type: processHostMessageType.terminalSignal,
      });
      return acknowledgement.operation === "signal"
        ? acknowledgement
        : yield* Effect.fail(protocolError());
    },
  );

  readonly write = Effect.fn("NativeProcessHostConnection.writeTerminal")(
    function* (
      this: TerminalOperations,
      input: Parameters<ManagedTerminalControl["write"]>[0],
    ) {
      const bytes = yield* copyInputChunk(
        input.bytes,
        this.#request.streamLimits.maximumDataChunkBytes,
      );
      return yield* this.#withInputAdmission(
        bytes.byteLength,
        this.#operation({
          body: {
            ...input,
            byteLength: bytes.byteLength,
            bytes,
          },
          type: processHostMessageType.terminalWrite,
        }).pipe(
          Effect.flatMap((acknowledgement) =>
            acknowledgement.operation === "write"
              ? Effect.succeed(acknowledgement)
              : Effect.fail(protocolError()),
          ),
        ),
      );
    },
  );

  #withInputAdmission<TValue>(
    byteLength: number,
    operation: Effect.Effect<TValue, NodeRuntimeError>,
  ): Effect.Effect<TValue, NodeRuntimeError> {
    return Effect.uninterruptibleMask((restore) =>
      this.#inputAdmission
        .takeIfAvailable(byteLength)
        .pipe(
          Effect.flatMap((admitted) =>
            admitted
              ? restore(operation).pipe(
                  Effect.ensuring(
                    this.#inputAdmission
                      .release(byteLength)
                      .pipe(Effect.asVoid),
                  ),
                )
              : Effect.fail(terminalInputSaturated()),
          ),
        ),
    );
  }

  readonly #operation = Effect.fn(
    "NativeProcessHostConnection.terminalOperation",
  )(function* (
    this: TerminalOperations,
    message: TerminalRequest,
  ): Effect.fn.Return<ProcessHostTerminalAcknowledgement, NodeRuntimeError> {
    if (yield* this.#fence.isFenced) {
      return yield* Effect.fail(terminalOutcomeUnknown());
    }
    const frame = yield* this.#outbound.encode(message);
    return yield* this.#terminalAdmission.withPermit(
      this.#dispatchAndAwait(message, frame),
    );
  });

  #dispatchAndAwait(
    message: TerminalRequest,
    frame: Buffer,
  ): Effect.Effect<ProcessHostTerminalAcknowledgement, NodeRuntimeError> {
    return Effect.uninterruptibleMask((restore) =>
      Effect.gen({ self: this }, function* () {
        if (yield* this.#fence.isFenced) {
          return yield* Effect.fail(terminalOutcomeUnknown());
        }
        const pending = yield* Deferred.make<
          ProcessHostTerminalAcknowledgement,
          NodeRuntimeError
        >();
        yield* this.#dispatch(frame, pending);
        return yield* restore(this.#await(message, pending)).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              this.#pending.release(pending);
            }),
          ),
        );
      }),
    );
  }

  #await(
    message: TerminalRequest,
    pending: PendingAcknowledgement,
  ): Effect.Effect<ProcessHostTerminalAcknowledgement, NodeRuntimeError> {
    return Deferred.await(pending).pipe(
      Effect.timeoutOrElse({
        duration: terminalOperationDeadline(message),
        orElse: () => Effect.fail(terminalOutcomeUnknown()),
      }),
      Effect.catch((error) =>
        this.fence().pipe(Effect.andThen(Effect.fail(error))),
      ),
      Effect.onInterrupt(() => this.fence()),
    );
  }

  #dispatch(
    frame: Buffer,
    pending: PendingAcknowledgement,
  ): Effect.Effect<void, NodeRuntimeError> {
    return this.#outbound.exclusive(
      Effect.gen({ self: this }, function* () {
        if (this.#pending.occupied) {
          return yield* Effect.fail(protocolError());
        }
        yield* this.#outbound.accept(frame);
        this.#pending.hold(pending);
        const written = yield* Effect.result(this.#outbound.write(frame));
        if (written._tag === "Failure") {
          yield* this.fence();
          return yield* Effect.fail(terminalOutcomeUnknown());
        }
      }),
    );
  }
}
