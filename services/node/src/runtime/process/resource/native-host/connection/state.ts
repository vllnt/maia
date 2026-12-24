import { Clock, Deferred, Effect, type Stream } from "effect";

import {
  makeNodeRuntimeError,
  NodeRuntimeError,
} from "../../../../errors/index.js";
import {
  type ManagedProcessExit,
  type ProcessCleanupOutcome,
  processResourcePolicy,
} from "../../contract/index.js";
import type {
  NativeProcessHostObservedSnapshot,
  NativeProcessHostPrepared,
  NativeProcessHostSamplingDiagnostics,
} from "../contract/index.js";
import {
  copyProcessHostSnapshotPayloadInto,
  decodeStoredHostSamplingMetrics,
  decodeStoredProcessHostSnapshotPayload,
  PROCESS_HOST_SNAPSHOT_PAYLOAD_BYTES,
  type ProcessHostMessage,
  processHostMessageType,
  type ProcessHostSnapshotPayload,
} from "../protocol/index.js";

import type { NativeProcessHostOutput } from "./output.js";

type PreparedMessage = Extract<
  ProcessHostMessage,
  { readonly type: typeof processHostMessageType.prepared }
>["body"];

export type NativeProcessHostInboundMessage = Extract<
  ProcessHostMessage,
  {
    readonly type:
      | typeof processHostMessageType.cleanup
      | typeof processHostMessageType.exit
      | typeof processHostMessageType.failed
      | typeof processHostMessageType.prepared
      | typeof processHostMessageType.snapshot
      | typeof processHostMessageType.started
      | typeof processHostMessageType.stderrData
      | typeof processHostMessageType.stdoutData;
  }
>;

const inboundMessageTypes = new Set<ProcessHostMessage["type"]>([
  processHostMessageType.cleanup,
  processHostMessageType.exit,
  processHostMessageType.failed,
  processHostMessageType.prepared,
  processHostMessageType.snapshot,
  processHostMessageType.started,
  processHostMessageType.stderrData,
  processHostMessageType.stdoutData,
]);

export const isNativeProcessHostInboundMessage = (
  message: ProcessHostMessage,
): message is NativeProcessHostInboundMessage =>
  inboundMessageTypes.has(message.type);

type StateDeferreds = {
  readonly cleanup: Deferred.Deferred<ProcessCleanupOutcome, NodeRuntimeError>;
  readonly exit: Deferred.Deferred<ManagedProcessExit, NodeRuntimeError>;
  readonly outputStopped: Deferred.Deferred<true>;
  readonly prepared: Deferred.Deferred<PreparedMessage, NodeRuntimeError>;
  readonly started: Deferred.Deferred<true, NodeRuntimeError>;
};

type NativeProcessHostStateInput = {
  readonly clock: Clock.Clock;
  readonly deferreds: StateDeferreds;
  readonly output: NativeProcessHostOutput;
  readonly releaseAdmission: Effect.Effect<void>;
  readonly snapshots: BoundedSnapshotHistory;
};

class BoundedSnapshotHistory {
  readonly #observedAtMilliseconds = new Float64Array(
    processResourcePolicy.maximumRawSamplesPerTree,
  );
  readonly #payloads = Buffer.allocUnsafe(
    processResourcePolicy.maximumRawSamplesPerTree *
      PROCESS_HOST_SNAPSHOT_PAYLOAD_BYTES,
  );
  #next = 0;
  #sampleCount = 0;
  #size = 0;

  append(
    snapshot: ProcessHostSnapshotPayload,
    observedAtMilliseconds: number,
  ): void {
    this.#observedAtMilliseconds[this.#next] = observedAtMilliseconds;
    copyProcessHostSnapshotPayloadInto(
      snapshot,
      this.#payloads,
      this.#next * PROCESS_HOST_SNAPSHOT_PAYLOAD_BYTES,
    );
    this.#advance();
  }

  appendEncoded(payload: Buffer, observedAtMilliseconds: number): void {
    this.#observedAtMilliseconds[this.#next] = observedAtMilliseconds;
    payload.copy(
      this.#payloads,
      this.#next * PROCESS_HOST_SNAPSHOT_PAYLOAD_BYTES,
    );
    this.#advance();
  }

  #advance(): void {
    this.#sampleCount += 1;
    this.#next =
      (this.#next + 1) % processResourcePolicy.maximumRawSamplesPerTree;
    this.#size = Math.min(
      this.#size + 1,
      processResourcePolicy.maximumRawSamplesPerTree,
    );
  }

  diagnostics(): NativeProcessHostSamplingDiagnostics {
    const latest = this.#latestIndex();
    return {
      ...(latest === undefined
        ? {}
        : { host: decodeStoredHostSamplingMetrics(this.#payload(latest)) }),
      observedAtMilliseconds: this.#retainedIndices().map(
        (index) => this.#observedAtMilliseconds[index] ?? 0,
      ),
      retainedSampleCount: this.#size,
      sampleCount: this.#sampleCount,
    };
  }

  latest(): NativeProcessHostObservedSnapshot | undefined {
    const latest = this.#latestIndex();
    return latest === undefined ? undefined : this.#materialize(latest);
  }

  values(): readonly NativeProcessHostObservedSnapshot[] {
    return this.#retainedIndices().map((index) => this.#materialize(index));
  }

  #latestIndex(): number | undefined {
    if (this.#size === 0) return;
    return (
      (this.#next - 1 + processResourcePolicy.maximumRawSamplesPerTree) %
      processResourcePolicy.maximumRawSamplesPerTree
    );
  }

  #materialize(index: number): NativeProcessHostObservedSnapshot {
    return {
      ...decodeStoredProcessHostSnapshotPayload(this.#payload(index)),
      observedAt: new Date(
        this.#observedAtMilliseconds[index] ?? 0,
      ).toISOString(),
    };
  }

  #payload(index: number): Buffer {
    const offset = index * PROCESS_HOST_SNAPSHOT_PAYLOAD_BYTES;
    return this.#payloads.subarray(
      offset,
      offset + PROCESS_HOST_SNAPSHOT_PAYLOAD_BYTES,
    );
  }

  #retainedIndices(): readonly number[] {
    const start =
      (this.#next -
        this.#size +
        processResourcePolicy.maximumRawSamplesPerTree) %
      processResourcePolicy.maximumRawSamplesPerTree;
    return Array.from(
      { length: this.#size },
      (_, index) =>
        (start + index) % processResourcePolicy.maximumRawSamplesPerTree,
    );
  }
}

type HostFailure = Extract<
  NativeProcessHostInboundMessage,
  { readonly type: typeof processHostMessageType.failed }
>["body"];

const sharedReadDenial = "read_denial_shared_ancestor";

/**
 * The helper refused a launch because a read denial lies below a shared
 * sticky folder; `folder` names that folder, or is empty when the helper
 * could not.
 */
export class SharedReadDenialError extends NodeRuntimeError {
  readonly #folder: string;

  constructor(folder: string) {
    super({
      code: "transport_failed",
      message: [
        "Maia's protected data is under a shared sticky directory. Set XDG_RUNTIME_DIR, runtime.root, or MAIA_HOME to a private location outside it and restart the Node.",
        ...(folder === "" ? [] : ["Check the Node log for the folder."]),
      ].join(" "),
      retryable: false,
    });
    this.#folder = folder;
  }

  get folder(): string {
    return this.#folder;
  }
}

const sharedReadDenialOf = ({ code, diagnostic, phase }: HostFailure) =>
  code === "path_invalid" &&
  phase === "prepare" &&
  (diagnostic === sharedReadDenial ||
    diagnostic.startsWith(`${sharedReadDenial}:/`))
    ? new SharedReadDenialError(diagnostic.slice(sharedReadDenial.length + 1))
    : undefined;

/**
 * What a person can do when the helper refuses a launch for want of a
 * delegated cgroup: the fix `maia status` names for the same blocker.
 */
const cgroupDelegationFix =
  "Run the Node in a cgroup delegated to its user: a systemd user unit with Delegate=yes and DelegateSubgroup=node, or systemd-run --user -p Delegate=yes -p DelegateSubgroup=node. Without a user manager, run loginctl enable-linger for the user first.";

const nextStepOf = ({ diagnostic }: HostFailure): string =>
  diagnostic === "cgroup_delegation_unavailable"
    ? `. ${cgroupDelegationFix}`
    : "";

const hostFailure = (failure: HostFailure): NodeRuntimeError =>
  sharedReadDenialOf(failure) ??
  makeNodeRuntimeError(
    failure.code === "outcome_unknown" ? "outcome_unknown" : "transport_failed",
    `The Maia native process host reported ${failure.phase}/${failure.code}: ${failure.diagnostic}${nextStepOf(failure)}`,
  );

const reportedHostExit = (
  failure: HostFailure,
  error: NodeRuntimeError,
): ManagedProcessExit => ({
  hostFailure: {
    code: failure.code,
    diagnostic:
      error instanceof SharedReadDenialError
        ? error.message
        : failure.diagnostic,
    phase: failure.phase,
  },
  reason: "host_failed",
  state: "failed",
});

const cleanupOutcome = (
  proof: Extract<
    ProcessHostMessage,
    { readonly type: typeof processHostMessageType.cleanup }
  >["body"],
): ProcessCleanupOutcome =>
  proof === "cleanup_unknown"
    ? { reason: "cleanup_unknown", state: "unknown" }
    : { proof, state: "clean" };

const noSignal: null = JSON.parse("null");

const managedExit = (
  body: Extract<
    ProcessHostMessage,
    { readonly type: typeof processHostMessageType.exit }
  >["body"],
): ManagedProcessExit => ({
  code: body.code,
  signal: body.signal === "none" ? noSignal : body.signal,
  state: "exited",
});

const makeDeferreds = () =>
  Effect.all({
    cleanup: Deferred.make<ProcessCleanupOutcome, NodeRuntimeError>(),
    exit: Deferred.make<ManagedProcessExit, NodeRuntimeError>(),
    outputStopped: Deferred.make<true>(),
    prepared: Deferred.make<PreparedMessage, NodeRuntimeError>(),
    started: Deferred.make<true, NodeRuntimeError>(),
  });

export class NativeProcessHostState {
  readonly #clock: Clock.Clock;
  readonly #deferreds: StateDeferreds;
  readonly #output: NativeProcessHostOutput;
  readonly #releaseAdmission: Effect.Effect<void>;
  readonly #snapshots: BoundedSnapshotHistory;

  private constructor(input: NativeProcessHostStateInput) {
    this.#clock = input.clock;
    this.#deferreds = input.deferreds;
    this.#output = input.output;
    this.#releaseAdmission = input.releaseAdmission;
    this.#snapshots = input.snapshots;
  }

  static readonly make = (
    output: NativeProcessHostOutput,
    releaseAdmission: Effect.Effect<void>,
  ) =>
    Effect.all({
      clock: Clock.Clock,
      deferreds: makeDeferreds(),
      snapshots: Effect.sync(() => new BoundedSnapshotHistory()),
    }).pipe(
      Effect.map(
        ({ clock, deferreds, snapshots }) =>
          new NativeProcessHostState({
            clock,
            deferreds,
            output,
            releaseAdmission,
            snapshots,
          }),
      ),
    );

  get cleanup(): Effect.Effect<ProcessCleanupOutcome, NodeRuntimeError> {
    return Deferred.await(this.#deferreds.cleanup);
  }

  get exit(): Effect.Effect<ManagedProcessExit, NodeRuntimeError> {
    return Deferred.await(this.#deferreds.exit);
  }

  get latestSnapshot(): Effect.Effect<
    NativeProcessHostObservedSnapshot | undefined
  > {
    return Effect.sync(() => this.#snapshots.latest());
  }

  get prepared(): Effect.Effect<NativeProcessHostPrepared, NodeRuntimeError> {
    return Deferred.await(this.#deferreds.prepared).pipe(
      Effect.tapError((error) =>
        error instanceof SharedReadDenialError && error.folder !== ""
          ? Effect.logWarning(
              `maia.node.read_denial_shared_ancestor ${JSON.stringify(error.folder)}`,
            )
          : Effect.void,
      ),
      Effect.map(({ capabilityBitmap, selectedTier, targetTriple }) => ({
        capabilityBitmap,
        selectedTier,
        targetTriple,
      })),
    );
  }

  get recentSnapshots(): Effect.Effect<
    readonly NativeProcessHostObservedSnapshot[]
  > {
    return Effect.sync(() => this.#snapshots.values());
  }

  get samplingDiagnostics(): Effect.Effect<NativeProcessHostSamplingDiagnostics> {
    return Effect.sync(() => this.#snapshots.diagnostics());
  }

  get standardError(): Stream.Stream<Uint8Array, NodeRuntimeError> {
    return this.#output.standardError;
  }

  get standardOutput(): Stream.Stream<Uint8Array, NodeRuntimeError> {
    return this.#output.standardOutput;
  }

  get started(): Effect.Effect<void, NodeRuntimeError> {
    return Deferred.await(this.#deferreds.started).pipe(Effect.asVoid);
  }

  /**
   * Publishes every outcome of a lost helper as one step. A holder that wakes
   * on the exit may close the scope that runs the reader; interrupted between
   * two of these, the reader would leave the output open and whoever reads it
   * would wait for ever.
   */
  failClosed(error: NodeRuntimeError): Effect.Effect<void> {
    return Effect.all(
      [
        Deferred.fail(this.#deferreds.cleanup, error),
        Deferred.succeed(this.#deferreds.exit, {
          reason: "host_protocol_failed",
          state: "failed",
        }),
        Deferred.fail(this.#deferreds.prepared, error),
        Deferred.fail(this.#deferreds.started, error),
        this.#output.fail(error),
      ],
      { discard: true },
    ).pipe(Effect.uninterruptible);
  }

  /**
   * Handles one message on the serialized native transport callback. This is
   * used when ProcessResourceManager owns admission, so cleanup has no
   * adapter permit to release. Effect Deferreds and bounded Queues remain the
   * lifecycle and fan-out primitives; their documented synchronous completion
   * APIs avoid scheduling one fiber for every 1 Hz snapshot.
   */
  handleSerialized(message: NativeProcessHostInboundMessage): void {
    switch (message.type) {
      case processHostMessageType.cleanup:
        this.#completeCleanupSerialized(message.body);
        return;
      case processHostMessageType.exit:
        this.#completeExitSerialized(message.body);
        return;
      case processHostMessageType.failed:
        this.#completeFailureSerialized(message.body);
        return;
      case processHostMessageType.prepared:
        this.#completePreparedSerialized(message.body);
        return;
      case processHostMessageType.snapshot:
        this.appendSnapshot(message.body);
        return;
      case processHostMessageType.started:
        Deferred.doneUnsafe(this.#deferreds.started, Effect.succeed(true));
        return;
      case processHostMessageType.stderrData:
        this.#output.offerSerialized("stderr", message.body);
        return;
      case processHostMessageType.stdoutData:
        this.#output.offerSerialized("stdout", message.body);
        return;
    }
  }

  handle(
    message: NativeProcessHostInboundMessage,
    terminateSaturated: Effect.Effect<boolean, NodeRuntimeError>,
  ): Effect.Effect<void, NodeRuntimeError> {
    switch (message.type) {
      case processHostMessageType.cleanup:
        return this.#handleCleanup(message.body);
      case processHostMessageType.exit:
        return this.#handleExit(message.body);
      case processHostMessageType.failed:
        return this.#handleReportedFailure(message.body);
      case processHostMessageType.prepared:
        return Deferred.succeed(this.#deferreds.prepared, message.body).pipe(
          Effect.asVoid,
        );
      case processHostMessageType.snapshot:
        return this.#appendSnapshotEffect(message.body);
      case processHostMessageType.started:
        return Deferred.succeed(this.#deferreds.started, true).pipe(
          Effect.asVoid,
        );
      case processHostMessageType.stderrData:
        return this.#offerOutput("stderr", message.body, terminateSaturated);
      case processHostMessageType.stdoutData:
        return this.#offerOutput("stdout", message.body, terminateSaturated);
    }
  }

  #appendSnapshotEffect(
    snapshot: ProcessHostSnapshotPayload,
  ): Effect.Effect<void> {
    return Effect.sync(() => {
      this.appendSnapshot(snapshot);
    });
  }

  /** The connection reader serializes this bounded in-memory projection. */
  appendSnapshot(snapshot: ProcessHostSnapshotPayload): void {
    this.#snapshots.append(snapshot, this.#clock.currentTimeMillisUnsafe());
  }

  appendSnapshotPayload(payload: Buffer): void {
    this.#snapshots.appendEncoded(
      payload,
      this.#clock.currentTimeMillisUnsafe(),
    );
  }

  #completeCleanupSerialized(
    proof: Extract<
      NativeProcessHostInboundMessage,
      { readonly type: typeof processHostMessageType.cleanup }
    >["body"],
  ): void {
    Deferred.doneUnsafe(
      this.#deferreds.cleanup,
      Effect.succeed(cleanupOutcome(proof)),
    );
  }

  #completeExitSerialized(
    body: Extract<
      NativeProcessHostInboundMessage,
      { readonly type: typeof processHostMessageType.exit }
    >["body"],
  ): void {
    Deferred.doneUnsafe(
      this.#deferreds.exit,
      Effect.succeed(managedExit(body)),
    );
    this.#output.endSerialized();
  }

  #completePreparedSerialized(prepared: PreparedMessage): void {
    Deferred.doneUnsafe(this.#deferreds.prepared, Effect.succeed(prepared));
  }

  #completeFailureSerialized(
    failure: Extract<
      NativeProcessHostInboundMessage,
      { readonly type: typeof processHostMessageType.failed }
    >["body"],
  ): void {
    const error = hostFailure(failure);
    Deferred.doneUnsafe(
      this.#deferreds.exit,
      Effect.succeed(reportedHostExit(failure, error)),
    );
    Deferred.doneUnsafe(this.#deferreds.prepared, Effect.fail(error));
    Deferred.doneUnsafe(this.#deferreds.started, Effect.fail(error));
    this.#output.failSerialized(error);
  }

  #handleCleanup(
    proof: Extract<
      NativeProcessHostInboundMessage,
      { readonly type: typeof processHostMessageType.cleanup }
    >["body"],
  ): Effect.Effect<void> {
    const outcome = cleanupOutcome(proof);
    // A proof that comes after the cleanup already failed releases nothing.
    return Deferred.succeed(this.#deferreds.cleanup, outcome).pipe(
      Effect.flatMap((settled) =>
        settled && outcome.state === "clean"
          ? this.#releaseAdmission
          : Effect.void,
      ),
    );
  }

  #handleExit(
    body: Extract<
      NativeProcessHostInboundMessage,
      { readonly type: typeof processHostMessageType.exit }
    >["body"],
  ): Effect.Effect<void> {
    return Effect.all(
      [
        Deferred.succeed(this.#deferreds.exit, managedExit(body)),
        this.#output.end,
      ],
      { discard: true },
    );
  }

  #handleReportedFailure(
    failure: Extract<
      NativeProcessHostInboundMessage,
      { readonly type: typeof processHostMessageType.failed }
    >["body"],
  ): Effect.Effect<void> {
    const error = hostFailure(failure);
    return Effect.all(
      [
        Deferred.succeed(
          this.#deferreds.exit,
          reportedHostExit(failure, error),
        ),
        Deferred.fail(this.#deferreds.prepared, error),
        Deferred.fail(this.#deferreds.started, error),
        this.#output.fail(error),
      ],
      { discard: true },
    );
  }

  #offerOutput(
    kind: "stderr" | "stdout",
    chunk: Uint8Array,
    terminateSaturated: Effect.Effect<boolean, NodeRuntimeError>,
  ): Effect.Effect<void, NodeRuntimeError> {
    return Deferred.isDone(this.#deferreds.outputStopped).pipe(
      Effect.flatMap((stopped) =>
        stopped
          ? Effect.void
          : this.#output
              .offer(kind, chunk)
              .pipe(
                Effect.catch((error) =>
                  error.code === "saturated"
                    ? this.#stopSaturatedOutput(error, terminateSaturated)
                    : Effect.fail(error),
                ),
              ),
      ),
    );
  }

  #stopSaturatedOutput(
    error: NodeRuntimeError,
    terminateSaturated: Effect.Effect<boolean, NodeRuntimeError>,
  ): Effect.Effect<void, NodeRuntimeError> {
    return Effect.gen({ self: this }, function* () {
      const first = yield* Deferred.succeed(
        this.#deferreds.outputStopped,
        true,
      );
      if (!first) return;
      yield* this.#output.fail(error);
      // EPIPE means the helper won the same overload/shutdown race. Its
      // stdout/exit channel remains the lifecycle authority, so preserve the
      // original saturation error and let the reader consume terminal proof.
      yield* terminateSaturated.pipe(Effect.ignore);
    });
  }
}
