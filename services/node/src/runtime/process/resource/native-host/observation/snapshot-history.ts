import { processResourcePolicy } from "../../contract/index.js";
import {
  copyProcessHostSnapshotPayloadInto,
  decodeStoredHostSamplingMetrics,
  decodeStoredProcessHostSnapshotPayload,
  PROCESS_HOST_SNAPSHOT_PAYLOAD_BYTES,
  type ProcessHostSamplingMetrics,
  type ProcessHostSnapshotPayload,
} from "../protocol/index.js";

export type NativeProcessHostObservedSnapshot = ProcessHostSnapshotPayload & {
  readonly observedAt: string;
};

export type NativeProcessHostSamplingDiagnostics = {
  readonly host?: ProcessHostSamplingMetrics;
  readonly observedAtMilliseconds: readonly number[];
  readonly retainedSampleCount: number;
  readonly sampleCount: number;
};

export class BoundedSnapshotHistory {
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
