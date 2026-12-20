import {
  Clock,
  Duration,
  Effect,
  type FiberSet,
  MutableRef,
  Option,
  type Semaphore,
  Stream,
} from "effect";

import type { NodeRuntimeError } from "../../../../errors/index.js";
import {
  type ManagedProcessExit,
  type ManagedProcessInput,
  type ManagedTerminalControl,
  type ProcessCleanupOutcome,
  processResourcePolicy,
  type RegisteredProcessResourceLaunchRequest,
} from "../../contract/index.js";
import type { NativeProcessHostTransport } from "../bootstrap/index.js";
import {
  type NativeProcessHostObservedSnapshot,
  type NativeProcessHostOutput,
  type NativeProcessHostPrepared,
  type NativeProcessHostSamplingDiagnostics,
  NativeProcessHostState,
} from "../observation/index.js";
import {
  type ProcessHostLease,
  type ProcessHostMessage,
  processHostMessageType,
} from "../protocol/index.js";
import { ProcessHostProtocolSequence } from "../sequence/index.js";
import { TerminalOperations } from "../terminal/index.js";
import { NativeProcessHostOutbound, protocolError } from "../wire/index.js";

import { NativeProcessHostInbound } from "./inbound.js";

/**
 * What a launch that granted a lease leaves with its Node: the launch nonce a
 * later Node needs to adopt the tree, and `keep`, which lets the helper keep
 * the tree when the scope that holds the process ends.
 */
export type NativeProcessHostLeaseHandle = {
  readonly keep: Effect.Effect<void>;
  readonly nonce: Uint8Array;
};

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

/**
 * Whether the helper holds a lease, and whether this Node left the tree to it.
 * A connection that attached to a helper an earlier Node launched starts
 * granted: the helper refuses an attach without a live lease.
 */
type LeaseState = "granted" | "kept" | "none";

type NativeProcessHostConnectionParts = {
  readonly lease: MutableRef.MutableRef<LeaseState>;
  readonly nonce: Uint8Array;
  readonly outbound: NativeProcessHostOutbound;
  readonly sequence: ProcessHostProtocolSequence;
  readonly state: NativeProcessHostState;
  readonly terminal: TerminalOperations;
};

/** What the Node sends the helper, and the protocol sequence that orders it. */
const makeSending = Effect.fnUntraced(function* (
  input: NativeProcessHostConnectionInput,
) {
  const nonce = Buffer.from(input.nonce);
  const sequence =
    input.sequence ?? new ProcessHostProtocolSequence(input.nonce);
  const outbound = yield* NativeProcessHostOutbound.make({
    inputAdmission: input.inputAdmission,
    nonce,
    protocolAdmission: input.protocolAdmission,
    request: input.request,
    sequence,
    transport: input.transport,
  });
  return { nonce, outbound, sequence };
});

export class NativeProcessHostConnection {
  readonly #inbound: NativeProcessHostInbound;
  readonly #lease: MutableRef.MutableRef<LeaseState>;
  readonly #nonce: Uint8Array;
  readonly #outbound: NativeProcessHostOutbound;
  readonly #request: RegisteredProcessResourceLaunchRequest;
  readonly #serializedInbound: boolean;
  readonly #state: NativeProcessHostState;
  readonly #terminal: TerminalOperations;
  readonly #transport: NativeProcessHostTransport;
  /**
   * When the one wait for the helper's cleanup proof ends, on the monotonic
   * clock, once it started.
   */
  #cleanupWaitDeadline?: bigint;

  private constructor(
    input: NativeProcessHostConnectionInput,
    parts: NativeProcessHostConnectionParts,
  ) {
    this.#inbound = new NativeProcessHostInbound({
      outbound: parts.outbound,
      sequence: parts.sequence,
      state: parts.state,
      terminal: parts.terminal,
    });
    this.#lease = parts.lease;
    this.#nonce = parts.nonce;
    this.#outbound = parts.outbound;
    this.#request = input.request;
    this.#serializedInbound = input.serializedInbound;
    this.#state = parts.state;
    this.#terminal = parts.terminal;
    this.#transport = input.transport;
  }

  static readonly make = (input: NativeProcessHostConnectionInput) =>
    Effect.gen(function* () {
      const sending = yield* makeSending(input);
      const lease = MutableRef.make<LeaseState>(
        input.sequence === undefined ? "none" : "granted",
      );
      const state = yield* NativeProcessHostState.make(
        input.output,
        input.releaseAdmission,
      );
      const terminal = yield* TerminalOperations.make({
        cleanup: state.cleanup,
        fibers: input.fibers,
        inputAdmission: input.inputAdmission,
        leaseKept: () => MutableRef.get(lease) === "kept",
        outbound: sending.outbound,
        request: input.request,
        terminalAdmission: input.terminalAdmission,
        transport: input.transport,
      });
      return new NativeProcessHostConnection(input, {
        ...sending,
        lease,
        state,
        terminal,
      });
    });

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
          write: (chunk) => this.#outbound.writeInput(chunk),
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
          close: (identity) => this.#terminal.close(identity),
          resize: (input) => this.#terminal.resize(input),
          signal: (input) => this.#terminal.signal(input),
          write: (input) => this.#terminal.write(input),
        }
      : undefined;
  }

  get started(): Effect.Effect<void, NodeRuntimeError> {
    return this.#state.started;
  }

  readonly acceptChunk = (
    chunk: Uint8Array,
  ): Effect.Effect<void, NodeRuntimeError> => this.#inbound.acceptChunk(chunk);

  get closeInput(): Effect.Effect<void, NodeRuntimeError> {
    return this.#outbound
      .sendIfAccepted({
        type: processHostMessageType.stdinClose,
      })
      .pipe(Effect.asVoid);
  }

  readonly launch = (
    message: Extract<
      ProcessHostMessage,
      { readonly type: typeof processHostMessageType.launch }
    >,
  ): Effect.Effect<void, NodeRuntimeError> => this.#outbound.send(message);

  get runReader(): Effect.Effect<void> {
    const listenSerialized = this.#transport.listenSerialized;
    const read =
      this.#serializedInbound && listenSerialized !== undefined
        ? listenSerialized((chunk) => {
            this.#inbound.acceptChunkSerialized(chunk);
          })
        : Stream.runForEach(this.#transport.read, (chunk) =>
            this.acceptChunk(chunk),
          );
    return read.pipe(
      Effect.andThen(this.#inbound.finishRead()),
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
    return MutableRef.get(this.#lease) === "none" || keep === undefined
      ? undefined
      : {
          keep: Effect.sync(() => {
            MutableRef.set(this.#lease, "kept");
          }).pipe(Effect.andThen(keep)),
          nonce: this.#nonce,
        };
  }

  /** Grants the helper a lease: it keeps the tree if this connection closes. */
  readonly sendLease = (
    lease: ProcessHostLease,
  ): Effect.Effect<void, NodeRuntimeError> =>
    this.#outbound
      .send({ body: lease, type: processHostMessageType.lease })
      .pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            MutableRef.set(this.#lease, "granted");
          }),
        ),
      );

  get sendStart(): Effect.Effect<void, NodeRuntimeError> {
    return this.#outbound.send({ type: processHostMessageType.start });
  }

  get terminate(): Effect.Effect<ProcessCleanupOutcome, NodeRuntimeError> {
    return this.#cleanupWaitLeft.pipe(
      Effect.flatMap((waitLeft) =>
        this.#outbound
          .sendIfAccepted({
            body: "manual",
            type: processHostMessageType.terminate,
          })
          .pipe(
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
      return this.#terminal.fence().pipe(Effect.ignore);
    }
    return this.#cleanupWaitLeft.pipe(
      Effect.flatMap((waitLeft) =>
        this.#outbound
          .sendIfAccepted({
            body: "manager_scope_closed",
            type: processHostMessageType.terminate,
          })
          .pipe(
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

  #failClosed(error: NodeRuntimeError): Effect.Effect<void> {
    return this.#state
      .failClosed(error)
      .pipe(Effect.andThen(this.#terminal.fence()));
  }
}
