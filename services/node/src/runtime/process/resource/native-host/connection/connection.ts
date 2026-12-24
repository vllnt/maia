import {
  Clock,
  Deferred,
  Duration,
  Effect,
  FiberSet,
  Option,
  Semaphore,
  Stream,
} from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../../errors/index.js";
import {
  type ManagedProcessExit,
  type ManagedProcessInput,
  type ManagedTerminalControl,
  type ProcessCleanupOutcome,
  processResourcePolicy,
  type RegisteredProcessResourceLaunchRequest,
} from "../../contract/index.js";
import type { NativeProcessHostTransport } from "../contract/index.js";
import type {
  NativeProcessHostLeaseHandle,
  NativeProcessHostObservedSnapshot,
  NativeProcessHostPrepared,
  NativeProcessHostSamplingDiagnostics,
} from "../contract/index.js";
import {
  encodeProcessHostMessage,
  PROCESS_HOST_FRAME_HEADER_BYTES,
  PROCESS_HOST_MAX_PAYLOAD_BYTES,
  ProcessHostFrameParser,
  type ProcessHostLease,
  type ProcessHostMessage,
  processHostMessageType,
  ProcessHostProtocolError,
  ProcessHostProtocolSequence,
  type ProcessHostTerminalAcknowledgement,
} from "../protocol/index.js";

import type { NativeProcessHostOutput } from "./output.js";
import {
  isNativeProcessHostInboundMessage,
  NativeProcessHostState,
} from "./state.js";

type NativeProcessHostConnectionInput = {
  readonly fibers: FiberSet.FiberSet;
  readonly inputAdmission: Semaphore.Semaphore;
  readonly nonce: Uint8Array;
  readonly output: NativeProcessHostOutput;
  readonly protocolAdmission: Semaphore.Semaphore;
  readonly releaseAdmission: Effect.Effect<void>;
  readonly request: RegisteredProcessResourceLaunchRequest;
  /** Set when the connection attached to a helper an earlier Node launched. */
  readonly sequence?: ProcessHostProtocolSequence;
  readonly serializedInbound: boolean;
  readonly terminalAdmission: Semaphore.Semaphore;
  readonly transport: NativeProcessHostTransport;
};

type NativeProcessHostConnectionResources = {
  /** One write's frames go out together, before another write's. */
  readonly inputOrder: Semaphore.Semaphore;
  readonly state: NativeProcessHostState;
  readonly terminalFence: Deferred.Deferred<NodeRuntimeError>;
  readonly terminalFenceSettled: Deferred.Deferred<true>;
  readonly terminalFenceSettlementStarted: Deferred.Deferred<true>;
};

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

const protocolError = (cause?: unknown): NodeRuntimeError =>
  makeNodeRuntimeError(
    "frame_invalid",
    cause instanceof ProcessHostProtocolError
      ? `The Maia native process-host protocol failed closed (${cause.reason}).`
      : "The Maia native process-host protocol failed closed.",
  );

const copyInputChunk = (
  chunk: Uint8Array,
  maximumBytes: number,
): Effect.Effect<Buffer, NodeRuntimeError> =>
  chunk.byteLength === 0 || chunk.byteLength > maximumBytes
    ? Effect.fail(protocolError())
    : Effect.succeed(Buffer.from(chunk));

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

const terminalOutcomeUnknown = (): NodeRuntimeError =>
  makeNodeRuntimeError(
    "outcome_unknown",
    "The Maia native Terminal operation acknowledgement is unknown and must not be replayed.",
  );

const terminalInputSaturated = (): NodeRuntimeError =>
  makeNodeRuntimeError(
    "saturated",
    "The Maia native Terminal input buffer is saturated.",
  );

const terminalOperationDeadline = (message: TerminalRequest) =>
  message.type === processHostMessageType.terminalClose
    ? processResourcePolicy.terminalCloseAcknowledgementDeadline
    : processResourcePolicy.terminalAcknowledgementDeadline;

const cleanupFromProof = (
  proof: Extract<
    ProcessHostTerminalAcknowledgement,
    { readonly operation: "close" }
  >["cleanup"],
): ProcessCleanupOutcome =>
  proof === "cleanup_unknown"
    ? { reason: "cleanup_unknown", state: "unknown" }
    : { proof, state: "clean" };

const cleanupMatches = (
  observed: ProcessCleanupOutcome,
  acknowledged: ProcessCleanupOutcome,
): boolean =>
  observed.state === acknowledged.state &&
  (observed.state === "unknown"
    ? acknowledged.state === "unknown" &&
      observed.reason === acknowledged.reason
    : acknowledged.state === "clean" && observed.proof === acknowledged.proof);

export class NativeProcessHostConnection {
  readonly #inputAdmission: Semaphore.Semaphore;
  readonly #inputOrder: Semaphore.Semaphore;
  readonly #fibers: FiberSet.FiberSet;
  readonly #nonce: Uint8Array;
  readonly #parser: ProcessHostFrameParser;
  readonly #protocolAdmission: Semaphore.Semaphore;
  readonly #request: RegisteredProcessResourceLaunchRequest;
  readonly #serializedInbound: boolean;
  readonly #sequence: ProcessHostProtocolSequence;
  readonly #state: NativeProcessHostState;
  readonly #terminalAdmission: Semaphore.Semaphore;
  readonly #terminalFence: Deferred.Deferred<NodeRuntimeError>;
  readonly #terminalFenceSettlementStarted: Deferred.Deferred<true>;
  readonly #terminalFenceSettled: Deferred.Deferred<true>;
  readonly #transport: NativeProcessHostTransport;
  /**
   * Whether the helper holds a lease, and whether this Node left the tree to
   * it. A connection that attached to a helper an earlier Node launched starts
   * granted: the helper refuses an attach without a live lease.
   */
  #lease: "granted" | "kept" | "none";
  /**
   * When the one wait for the helper's cleanup proof ends, on the monotonic
   * clock, once it started.
   */
  #cleanupWaitDeadline?: bigint;
  #pendingTerminal?: Deferred.Deferred<
    ProcessHostTerminalAcknowledgement,
    NodeRuntimeError
  >;

  private constructor(
    input: NativeProcessHostConnectionInput,
    resources: NativeProcessHostConnectionResources,
  ) {
    this.#inputAdmission = input.inputAdmission;
    this.#inputOrder = resources.inputOrder;
    this.#fibers = input.fibers;
    this.#lease = input.sequence === undefined ? "none" : "granted";
    this.#nonce = Buffer.from(input.nonce);
    this.#parser = new ProcessHostFrameParser(
      PROCESS_HOST_FRAME_HEADER_BYTES + PROCESS_HOST_MAX_PAYLOAD_BYTES,
    );
    this.#protocolAdmission = input.protocolAdmission;
    this.#request = input.request;
    this.#serializedInbound = input.serializedInbound;
    this.#sequence =
      input.sequence ?? new ProcessHostProtocolSequence(input.nonce);
    this.#state = resources.state;
    this.#terminalAdmission = input.terminalAdmission;
    this.#terminalFence = resources.terminalFence;
    this.#terminalFenceSettlementStarted =
      resources.terminalFenceSettlementStarted;
    this.#terminalFenceSettled = resources.terminalFenceSettled;
    this.#transport = input.transport;
  }

  static readonly make = (input: NativeProcessHostConnectionInput) =>
    Effect.all({
      inputOrder: Semaphore.make(1),
      state: NativeProcessHostState.make(input.output, input.releaseAdmission),
      terminalFence: Deferred.make<NodeRuntimeError>(),
      terminalFenceSettled: Deferred.make<true>(),
      terminalFenceSettlementStarted: Deferred.make<true>(),
    }).pipe(
      Effect.map(
        (resources) => new NativeProcessHostConnection(input, resources),
      ),
    );

  get cleanup(): Effect.Effect<ProcessCleanupOutcome, NodeRuntimeError> {
    return this.#state.cleanup;
  }

  get exit(): Effect.Effect<ManagedProcessExit, NodeRuntimeError> {
    return this.#state.exit;
  }

  get latestSnapshot(): Effect.Effect<
    NativeProcessHostObservedSnapshot | undefined
  > {
    return this.#state.latestSnapshot;
  }

  get prepared(): Effect.Effect<NativeProcessHostPrepared, NodeRuntimeError> {
    return this.#state.prepared;
  }

  get recentSnapshots(): Effect.Effect<
    readonly NativeProcessHostObservedSnapshot[]
  > {
    return this.#state.recentSnapshots;
  }

  get samplingDiagnostics(): Effect.Effect<NativeProcessHostSamplingDiagnostics> {
    return this.#state.samplingDiagnostics;
  }

  get standardError(): Stream.Stream<Uint8Array, NodeRuntimeError> {
    return this.#state.standardError;
  }

  get standardInput(): ManagedProcessInput | undefined {
    return this.#request.owner.kind !== "interactive-terminal" &&
      this.#request.standardInput === "pipe"
      ? {
          close: this.closeInput,
          write: (chunk) => this.writeInput(chunk),
        }
      : undefined;
  }

  get standardOutput(): Stream.Stream<Uint8Array, NodeRuntimeError> {
    return this.#state.standardOutput;
  }

  get terminalControl(): ManagedTerminalControl | undefined {
    return this.#request.owner.kind === "interactive-terminal" &&
      this.#request.interactiveTerminal !== undefined
      ? {
          close: (identity) => this.closeTerminal(identity),
          resize: (input) => this.resizeTerminal(input),
          signal: (input) => this.signalTerminal(input),
          write: (input) => this.writeTerminal(input),
        }
      : undefined;
  }

  get started(): Effect.Effect<void, NodeRuntimeError> {
    return this.#state.started;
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

  get closeInput(): Effect.Effect<void, NodeRuntimeError> {
    return this.#sendIfAccepted({
      type: processHostMessageType.stdinClose,
    }).pipe(Effect.asVoid);
  }

  readonly finishRead = Effect.fn("NativeProcessHostConnection.finishRead")(
    function* (this: NativeProcessHostConnection) {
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

  readonly launch = (
    message: Extract<
      ProcessHostMessage,
      { readonly type: typeof processHostMessageType.launch }
    >,
  ): Effect.Effect<void, NodeRuntimeError> => this.#send(message);

  get runReader(): Effect.Effect<void> {
    const listenSerialized = this.#transport.listenSerialized;
    const read =
      this.#serializedInbound && listenSerialized !== undefined
        ? listenSerialized((chunk) => {
            this.#acceptChunkSerialized(chunk);
          })
        : Stream.runForEach(this.#transport.read, (chunk) =>
            this.acceptChunk(chunk),
          );
    return read.pipe(
      Effect.andThen(this.finishRead()),
      Effect.catch((error) => this.#failClosed(error)),
    );
  }

  /**
   * What a Node keeps once the helper holds a lease; none before. `keep` leaves
   * the tree to the helper: closing the scope then ends the control channel and
   * neither waits for the tree's cleanup nor aborts the helper.
   */
  get lease(): NativeProcessHostLeaseHandle | undefined {
    const keep = this.#transport.keep;
    return this.#lease === "none" || keep === undefined
      ? undefined
      : {
          keep: Effect.sync(() => {
            this.#lease = "kept";
          }).pipe(Effect.andThen(keep)),
          nonce: this.#nonce,
        };
  }

  /** Grants the helper a lease: it keeps the tree if this connection closes. */
  readonly sendLease = (
    lease: ProcessHostLease,
  ): Effect.Effect<void, NodeRuntimeError> =>
    this.#send({ body: lease, type: processHostMessageType.lease }).pipe(
      Effect.tap(() =>
        Effect.sync(() => {
          this.#lease = "granted";
        }),
      ),
    );

  get sendStart(): Effect.Effect<void, NodeRuntimeError> {
    return this.#send({ type: processHostMessageType.start });
  }

  get terminate(): Effect.Effect<ProcessCleanupOutcome, NodeRuntimeError> {
    return this.#cleanupWaitLeft.pipe(
      Effect.flatMap((waitLeft) =>
        this.#sendIfAccepted({
          body: "manual",
          type: processHostMessageType.terminate,
        }).pipe(
          Effect.andThen(this.cleanup),
          Effect.timeoutOrElse({
            duration: waitLeft,
            orElse: () => Effect.fail(protocolError()),
          }),
        ),
      ),
      Effect.tapError(() => this.#giveUpOnHelper),
    );
  }

  get scopeCleanup(): Effect.Effect<void> {
    if (this.#request.owner.kind === "interactive-terminal") {
      return this.#fenceTerminalAuthority().pipe(Effect.ignore);
    }
    return this.#cleanupWaitLeft.pipe(
      Effect.flatMap((waitLeft) =>
        this.#sendIfAccepted({
          body: "manager_scope_closed",
          type: processHostMessageType.terminate,
        }).pipe(
          Effect.andThen(this.#transport.closeInput),
          Effect.andThen(this.cleanup),
          Effect.timeoutOption(waitLeft),
        ),
      ),
      Effect.flatMap((proof) =>
        Option.isSome(proof)
          ? this.#transport.abortHelper
          : this.#giveUpOnHelper,
      ),
      Effect.catch(() => this.#giveUpOnHelper),
      Effect.ignore,
    );
  }

  /**
   * Ends a stop that has no proof by its deadline: every outcome still
   * pending fails before the Node aborts the helper, so none waits on output
   * the helper may end after the reader has ended, and a proof that comes
   * later releases nothing. The connection aborts an ordinary tree's helper
   * directly, not through the terminal fence, whose own input close could
   * hold it past the wait. A Terminal's fence owns its abort: its input close sends an
   * adopted Terminal's fallback stop, which an earlier abort would cut off.
   */
  get #giveUpOnHelper(): Effect.Effect<void> {
    return this.#request.owner.kind === "interactive-terminal"
      ? this.#failClosed(protocolError())
      : this.#state
          .failClosed(protocolError())
          .pipe(Effect.andThen(this.#transport.abortHelper));
  }

  /**
   * The time left to wait for the helper's cleanup proof. The first stop or
   * scope close starts one wait of `hostCleanupWaitMilliseconds`; a scope
   * close that interrupted a stop, or a later stop, waits out the rest of it,
   * so an outer deadline never adds a second wait.
   */
  get #cleanupWaitLeft(): Effect.Effect<Duration.Duration> {
    return Effect.flatMap(Clock.monotonicTimeNanos, (now) =>
      Effect.sync(() => {
        this.#cleanupWaitDeadline ??=
          now +
          BigInt(processResourcePolicy.hostCleanupWaitMilliseconds) *
            1_000_000n;
        const left = this.#cleanupWaitDeadline - now;
        return Duration.nanos(left > 0n ? left : 0n);
      }),
    );
  }

  readonly writeInput = Effect.fn("NativeProcessHostConnection.writeInput")(
    function* (
      this: NativeProcessHostConnection,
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

  readonly closeTerminal = Effect.fn(
    "NativeProcessHostConnection.closeTerminal",
  )(function* (
    this: NativeProcessHostConnection,
    body: Extract<
      TerminalRequest,
      { readonly type: typeof processHostMessageType.terminalClose }
    >["body"],
  ) {
    const acknowledgement = yield* this.#terminalOperation({
      body,
      type: processHostMessageType.terminalClose,
    });
    if (acknowledgement.operation !== "close") {
      return yield* Effect.fail(protocolError());
    }
    const acknowledgedCleanup = cleanupFromProof(acknowledgement.cleanup);
    const observedCleanup = yield* this.#observeTerminalCleanup();
    if (!cleanupMatches(observedCleanup, acknowledgedCleanup)) {
      yield* this.#fenceTerminalAuthority();
      return yield* Effect.fail(terminalOutcomeUnknown());
    }
    return {
      ...acknowledgement,
      cleanup: observedCleanup,
    };
  });

  readonly #observeTerminalCleanup = Effect.fn(
    "NativeProcessHostConnection.observeTerminalCleanup",
  )(function* (this: NativeProcessHostConnection) {
    return yield* this.cleanup.pipe(
      Effect.timeoutOrElse({
        duration: processResourcePolicy.terminalCloseAcknowledgementDeadline,
        orElse: () => Effect.fail(terminalOutcomeUnknown()),
      }),
      Effect.catch((error) =>
        this.#fenceTerminalAuthority().pipe(Effect.andThen(Effect.fail(error))),
      ),
      Effect.onInterrupt(() => this.#fenceTerminalAuthority()),
    );
  });

  readonly resizeTerminal = Effect.fn(
    "NativeProcessHostConnection.resizeTerminal",
  )(function* (
    this: NativeProcessHostConnection,
    body: Extract<
      TerminalRequest,
      { readonly type: typeof processHostMessageType.terminalResize }
    >["body"],
  ) {
    const acknowledgement = yield* this.#terminalOperation({
      body,
      type: processHostMessageType.terminalResize,
    });
    return acknowledgement.operation === "resize"
      ? acknowledgement
      : yield* Effect.fail(protocolError());
  });

  readonly signalTerminal = Effect.fn(
    "NativeProcessHostConnection.signalTerminal",
  )(function* (
    this: NativeProcessHostConnection,
    body: Extract<
      TerminalRequest,
      { readonly type: typeof processHostMessageType.terminalSignal }
    >["body"],
  ) {
    const acknowledgement = yield* this.#terminalOperation({
      body,
      type: processHostMessageType.terminalSignal,
    });
    return acknowledgement.operation === "signal"
      ? acknowledgement
      : yield* Effect.fail(protocolError());
  });

  readonly writeTerminal = Effect.fn(
    "NativeProcessHostConnection.writeTerminal",
  )(function* (
    this: NativeProcessHostConnection,
    input: Parameters<ManagedTerminalControl["write"]>[0],
  ) {
    const bytes = yield* copyInputChunk(
      input.bytes,
      this.#request.streamLimits.maximumDataChunkBytes,
    );
    return yield* this.#withTerminalInputAdmission(
      bytes.byteLength,
      this.#terminalOperation({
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
  });

  #withTerminalInputAdmission<TValue>(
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

  readonly #terminalOperation = Effect.fn(
    "NativeProcessHostConnection.terminalOperation",
  )(function* (
    this: NativeProcessHostConnection,
    message: TerminalRequest,
  ): Effect.fn.Return<ProcessHostTerminalAcknowledgement, NodeRuntimeError> {
    if (yield* Deferred.isDone(this.#terminalFence)) {
      return yield* Effect.fail(terminalOutcomeUnknown());
    }
    const frame = yield* Effect.try({
      catch: protocolError,
      try: () => encodeProcessHostMessage(this.#nonce, message),
    });
    return yield* this.#terminalAdmission.withPermit(
      this.#dispatchAndAwaitTerminalOperation(message, frame),
    );
  });

  #dispatchAndAwaitTerminalOperation(
    message: TerminalRequest,
    frame: Buffer,
  ): Effect.Effect<ProcessHostTerminalAcknowledgement, NodeRuntimeError> {
    return Effect.uninterruptibleMask((restore) =>
      Effect.gen({ self: this }, function* () {
        if (yield* Deferred.isDone(this.#terminalFence)) {
          return yield* Effect.fail(terminalOutcomeUnknown());
        }
        const pending = yield* Deferred.make<
          ProcessHostTerminalAcknowledgement,
          NodeRuntimeError
        >();
        yield* this.#dispatchTerminalFrame(message, frame, pending);
        return yield* restore(
          this.#awaitTerminalAcknowledgement(message, pending),
        ).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              if (this.#pendingTerminal === pending) {
                this.#pendingTerminal = undefined;
              }
            }),
          ),
        );
      }),
    );
  }

  #awaitTerminalAcknowledgement(
    message: TerminalRequest,
    pending: Deferred.Deferred<
      ProcessHostTerminalAcknowledgement,
      NodeRuntimeError
    >,
  ): Effect.Effect<ProcessHostTerminalAcknowledgement, NodeRuntimeError> {
    return Deferred.await(pending).pipe(
      Effect.timeoutOrElse({
        duration: terminalOperationDeadline(message),
        orElse: () => Effect.fail(terminalOutcomeUnknown()),
      }),
      Effect.catch((error) =>
        this.#fenceTerminalAuthority().pipe(Effect.andThen(Effect.fail(error))),
      ),
      Effect.onInterrupt(() => this.#fenceTerminalAuthority()),
    );
  }

  #acceptFrame(frame: Buffer): Effect.Effect<void, NodeRuntimeError> {
    let message: ProcessHostMessage;
    try {
      message = this.#sequence.acceptOwned(frame);
    } catch (error) {
      return Effect.fail(protocolError(error));
    }
    if (message.type === processHostMessageType.terminalAcknowledged) {
      return this.#completeTerminalAcknowledgement(message.body);
    }
    this.#failPendingTerminalFor(message);
    if (!isNativeProcessHostInboundMessage(message)) {
      return Effect.fail(protocolError());
    }
    if (message.type === processHostMessageType.snapshot) {
      this.#state.appendSnapshot(message.body);
      return Effect.void;
    }
    return this.#state.handle(
      message,
      this.#sendIfAccepted({
        body: "host_failure",
        type: processHostMessageType.terminate,
      }),
    );
  }

  #acceptChunkSerialized(chunk: Uint8Array): void {
    try {
      this.#parser.pushOwnedSerialized(
        Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk),
        this.#acceptFrameSerialized,
      );
    } catch (error) {
      throw protocolError(error);
    }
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
      this.#completeTerminalAcknowledgementSerialized(message.body);
      return;
    }
    this.#failPendingTerminalFor(message);
    if (!isNativeProcessHostInboundMessage(message)) {
      throw protocolError();
    }
    this.#state.handleSerialized(message);
  };

  #failClosed(error: NodeRuntimeError): Effect.Effect<void> {
    return this.#state
      .failClosed(error)
      .pipe(Effect.andThen(this.#fenceTerminalAuthority()));
  }

  #completeTerminalAcknowledgement(
    acknowledgement: ProcessHostTerminalAcknowledgement,
  ): Effect.Effect<void, NodeRuntimeError> {
    const pending = this.#pendingTerminal;
    if (pending === undefined) return Effect.fail(protocolError());
    this.#pendingTerminal = undefined;
    Deferred.doneUnsafe(pending, Effect.succeed(acknowledgement));
    return Effect.void;
  }

  #completeTerminalAcknowledgementSerialized(
    acknowledgement: ProcessHostTerminalAcknowledgement,
  ): void {
    const pending = this.#pendingTerminal;
    if (pending === undefined) throw protocolError();
    this.#pendingTerminal = undefined;
    Deferred.doneUnsafe(pending, Effect.succeed(acknowledgement));
  }

  #failPendingTerminal(error: NodeRuntimeError): boolean {
    const pending = this.#pendingTerminal;
    if (pending === undefined) return false;
    this.#pendingTerminal = undefined;
    Deferred.doneUnsafe(pending, Effect.fail(error));
    return true;
  }

  #failPendingTerminalFor(message: ProcessHostMessage): void {
    if (
      message.type === processHostMessageType.cleanup ||
      message.type === processHostMessageType.failed
    ) {
      this.#failPendingTerminal(terminalOutcomeUnknown());
    }
  }

  readonly #fenceTerminalAuthority = Effect.fn(
    "NativeProcessHostConnection.fenceTerminalAuthority",
  )(function* (this: NativeProcessHostConnection) {
    return yield* Effect.uninterruptible(
      Effect.gen({ self: this }, function* () {
        const unknown = terminalOutcomeUnknown();
        const first = yield* Deferred.succeed(this.#terminalFence, unknown);
        if (first) {
          const worker = yield* FiberSet.run(
            this.#fibers,
            Effect.interruptible(this.#runTerminalFence()),
          );
          if (
            !(yield* Deferred.isDone(this.#terminalFenceSettled)) &&
            worker.pollUnsafe() !== undefined
          ) {
            yield* this.#settleTerminalFence();
          }
        }
        yield* Deferred.await(this.#terminalFenceSettled);
      }),
    );
  });

  readonly #runTerminalFence = Effect.fn(
    "NativeProcessHostConnection.runTerminalFence",
  )(function* (this: NativeProcessHostConnection) {
    return yield* Effect.gen({ self: this }, function* () {
      this.#failPendingTerminal(terminalOutcomeUnknown());
      yield* this.#transport.closeInput.pipe(
        Effect.timeoutOption(
          processResourcePolicy.terminalCloseAcknowledgementDeadline,
        ),
        Effect.ignore,
      );
      if (this.#lease === "kept") return;
      yield* Effect.result(
        this.cleanup.pipe(
          Effect.timeoutOption(
            processResourcePolicy.terminalCloseAcknowledgementDeadline,
          ),
        ),
      );
    }).pipe(Effect.ensuring(this.#settleTerminalFence()));
  });

  readonly #settleTerminalFence = Effect.fn(
    "NativeProcessHostConnection.settleTerminalFence",
  )(function* (this: NativeProcessHostConnection) {
    return yield* Effect.uninterruptible(
      Effect.gen({ self: this }, function* () {
        const first = yield* Deferred.succeed(
          this.#terminalFenceSettlementStarted,
          true,
        );
        if (first) {
          if (this.#lease !== "kept") {
            yield* Effect.exit(this.#transport.abortHelper);
          }
          yield* Deferred.succeed(this.#terminalFenceSettled, true);
        }
        yield* Deferred.await(this.#terminalFenceSettled);
      }),
    );
  });

  #dispatchTerminalFrame(
    message: TerminalRequest,
    frame: Buffer,
    pending: Deferred.Deferred<
      ProcessHostTerminalAcknowledgement,
      NodeRuntimeError
    >,
  ): Effect.Effect<void, NodeRuntimeError> {
    return this.#protocolAdmission.withPermit(
      Effect.gen({ self: this }, function* () {
        if (this.#pendingTerminal !== undefined) {
          return yield* Effect.fail(protocolError());
        }
        yield* Effect.try({
          catch: protocolError,
          try: () => this.#sequence.acceptOwned(frame),
        });
        this.#pendingTerminal = pending;
        const written = yield* Effect.result(this.#transport.write(frame));
        if (written._tag === "Failure") {
          yield* this.#fenceTerminalAuthority();
          return yield* Effect.fail(terminalOutcomeUnknown());
        }
      }),
    );
  }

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
      yield* this.#send({
        body: frame,
        type: processHostMessageType.stdinData,
      }).pipe(
        Effect.ensuring(
          this.#inputAdmission.release(frame.byteLength).pipe(Effect.asVoid),
        ),
      );
    });
  }

  #send(message: ProcessHostMessage): Effect.Effect<void, NodeRuntimeError> {
    return this.#protocolAdmission.withPermit(
      Effect.gen({ self: this }, function* () {
        const frame = yield* Effect.try({
          catch: protocolError,
          try: () => encodeProcessHostMessage(this.#nonce, message),
        });
        yield* Effect.try({
          catch: protocolError,
          try: () => this.#sequence.acceptOwned(frame),
        });
        yield* this.#transport.write(frame);
      }),
    );
  }

  #sendIfAccepted(
    message: ProcessHostMessage,
  ): Effect.Effect<boolean, NodeRuntimeError> {
    return this.#protocolAdmission.withPermit(
      Effect.gen({ self: this }, function* () {
        if (!this.#sequence.can(message.type)) return false;
        const frame = yield* Effect.try({
          catch: protocolError,
          try: () => encodeProcessHostMessage(this.#nonce, message),
        });
        yield* Effect.try({
          catch: protocolError,
          try: () => this.#sequence.acceptOwned(frame),
        });
        yield* this.#transport.write(frame);
        return true;
      }),
    );
  }
}
