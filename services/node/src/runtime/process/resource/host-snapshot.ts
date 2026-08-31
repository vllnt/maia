import {
  failProcessHostProtocol,
  makeProcessHostEnumCodec,
  ProcessHostPayloadReader,
  processHostSafeNumber,
} from "./host-frame.js";
import {
  PROCESS_HOST_KNOWN_CAPABILITY_BITMAP,
  processHostCapabilityBit,
  type ProcessHostMetricUnavailableReason,
  type ProcessHostMetricValue,
  type ProcessHostResourceMetrics,
  type ProcessHostSnapshotPayload,
} from "./host-protocol-contract.js";

const SNAPSHOT_METRIC_BITMAP = 511n;

const snapshotMetricBits = [1n, 2n, 4n, 8n, 16n, 32n, 64n, 128n, 256n] as const;

const metricUnavailableReasonCodec =
  makeProcessHostEnumCodec<ProcessHostMetricUnavailableReason>([
    ["not_exposed", 1],
    ["permission_denied", 2],
    ["platform_unsupported", 3],
    ["process_churn", 4],
  ]);

const snapshotFields = [
  "cpuTimeMilliseconds",
  "memoryBytes",
  "rssBytes",
  "observedPeakRssBytes",
  "processCount",
  "fileDescriptorCount",
  "ioReadBytes",
  "ioWriteBytes",
  "wallTimeMilliseconds",
] as const satisfies readonly (keyof ProcessHostResourceMetrics)[];

const targetMetricCapabilityBits = [
  processHostCapabilityBit.targetCpuTimeMetric,
  processHostCapabilityBit.targetMemoryMetric,
  processHostCapabilityBit.targetRssMetric,
  processHostCapabilityBit.targetObservedPeakRssMetric,
  processHostCapabilityBit.targetProcessCountMetric,
  processHostCapabilityBit.targetFileDescriptorMetric,
  processHostCapabilityBit.targetIoReadMetric,
  processHostCapabilityBit.targetIoWriteMetric,
  processHostCapabilityBit.targetWallTimeMetric,
] as const;

const hostMetricCapabilityBits = [
  processHostCapabilityBit.hostCpuTimeMetric,
  processHostCapabilityBit.hostMemoryMetric,
  processHostCapabilityBit.hostRssMetric,
  processHostCapabilityBit.hostObservedPeakRssMetric,
  processHostCapabilityBit.hostProcessCountMetric,
  processHostCapabilityBit.hostFileDescriptorMetric,
  processHostCapabilityBit.hostIoReadMetric,
  processHostCapabilityBit.hostIoWriteMetric,
  processHostCapabilityBit.hostWallTimeMetric,
] as const;

const SNAPSHOT_METRIC_VALUES_BYTES = snapshotMetricBits.length * 8;
const SNAPSHOT_METRICS_BYTES = 8 + SNAPSHOT_METRIC_VALUES_BYTES;
const HOST_METRICS_OFFSET = 8 + SNAPSHOT_METRICS_BYTES;
const HOST_METRIC_VALUES_OFFSET = HOST_METRICS_OFFSET + 8;

export const PROCESS_HOST_SNAPSHOT_PAYLOAD_BYTES =
  8 + SNAPSHOT_METRICS_BYTES * 2;

export type ProcessHostSamplingMetrics = Pick<
  ProcessHostResourceMetrics,
  "cpuTimeMilliseconds" | "fileDescriptorCount" | "observedPeakRssBytes"
>;

type EncodedMetricsValidation = {
  readonly capabilityBitmap: bigint;
  readonly capabilityBits: readonly bigint[];
  readonly offset: number;
  readonly payload: Buffer;
};

const validateEncodedSnapshotMetrics = (
  input: EncodedMetricsValidation,
): void => {
  const { capabilityBitmap, capabilityBits, offset, payload } = input;
  const metricBitmap = payload.readBigUInt64BE(offset);
  if ((metricBitmap & ~SNAPSHOT_METRIC_BITMAP) !== 0n) {
    throw failProcessHostProtocol("message_invalid");
  }
  snapshotMetricBits.forEach((bit, index) => {
    const available = (metricBitmap & bit) !== 0n;
    const raw = payload.readBigUInt64BE(offset + 8 + index * 8);
    if (!available) {
      metricUnavailableReasonCodec.decode(processHostSafeNumber(raw));
    } else if ((capabilityBitmap & (capabilityBits[index] ?? 0n)) === 0n) {
      throw failProcessHostProtocol("capability_invalid");
    }
  });
};

export const validateEncodedProcessHostSnapshotPayload = (
  payload: Buffer,
): bigint => {
  if (payload.byteLength !== PROCESS_HOST_SNAPSHOT_PAYLOAD_BYTES) {
    throw failProcessHostProtocol("message_invalid");
  }
  const capabilityBitmap = payload.readBigUInt64BE(0);
  if ((capabilityBitmap & ~PROCESS_HOST_KNOWN_CAPABILITY_BITMAP) !== 0n) {
    throw failProcessHostProtocol("message_invalid");
  }
  validateEncodedSnapshotMetrics({
    capabilityBitmap,
    capabilityBits: targetMetricCapabilityBits,
    offset: 8,
    payload,
  });
  validateEncodedSnapshotMetrics({
    capabilityBitmap,
    capabilityBits: hostMetricCapabilityBits,
    offset: HOST_METRICS_OFFSET,
    payload,
  });
  return capabilityBitmap;
};

const decodedSnapshotMetric = (
  raw: bigint,
  available: boolean,
): ProcessHostMetricValue =>
  available
    ? { state: "available", value: raw }
    : {
        reason: metricUnavailableReasonCodec.decode(processHostSafeNumber(raw)),
        state: "unavailable",
      };

class DecodedProcessHostResourceMetrics implements ProcessHostResourceMetrics {
  declare private readonly metricBitmap: bigint;
  declare private readonly values: Buffer;

  constructor(metricBitmap: bigint, values: Buffer) {
    Object.defineProperties(this, {
      metricBitmap: { value: metricBitmap },
      values: { value: values },
    });
  }

  get cpuTimeMilliseconds(): ProcessHostMetricValue {
    return this.metric(0);
  }
  get fileDescriptorCount(): ProcessHostMetricValue {
    return this.metric(5);
  }
  get ioReadBytes(): ProcessHostMetricValue {
    return this.metric(6);
  }
  get ioWriteBytes(): ProcessHostMetricValue {
    return this.metric(7);
  }
  get memoryBytes(): ProcessHostMetricValue {
    return this.metric(1);
  }
  get observedPeakRssBytes(): ProcessHostMetricValue {
    return this.metric(3);
  }
  get processCount(): ProcessHostMetricValue {
    return this.metric(4);
  }
  get rssBytes(): ProcessHostMetricValue {
    return this.metric(2);
  }
  get wallTimeMilliseconds(): ProcessHostMetricValue {
    return this.metric(8);
  }

  matchesCapability(
    capabilityBitmap: bigint,
    bits: readonly bigint[],
  ): boolean {
    return snapshotMetricBits.every(
      (bit, index) =>
        (this.metricBitmap & bit) === 0n ||
        (capabilityBitmap & (bits[index] ?? 0n)) !== 0n,
    );
  }

  writeInto(destination: Buffer, offset: number): void {
    destination.writeBigUInt64BE(this.metricBitmap, offset);
    this.values.copy(destination, offset + 8);
  }

  private metric(index: number): ProcessHostMetricValue {
    return decodedSnapshotMetric(
      this.values.readBigUInt64BE(index * 8),
      (this.metricBitmap & (snapshotMetricBits[index] ?? 0n)) !== 0n,
    );
  }
}

const metricsMatchCapability = (
  metrics: ProcessHostResourceMetrics,
  capabilityBitmap: bigint,
  bits: readonly bigint[],
): boolean => {
  if (metrics instanceof DecodedProcessHostResourceMetrics) {
    return metrics.matchesCapability(capabilityBitmap, bits);
  }
  return snapshotFields.every(
    (field, index) =>
      metrics[field].state === "unavailable" ||
      (capabilityBitmap & (bits[index] ?? 0n)) !== 0n,
  );
};

const materializeDecodedMetrics = (
  metrics: DecodedProcessHostResourceMetrics,
): ProcessHostResourceMetrics => ({
  cpuTimeMilliseconds: metrics.cpuTimeMilliseconds,
  fileDescriptorCount: metrics.fileDescriptorCount,
  ioReadBytes: metrics.ioReadBytes,
  ioWriteBytes: metrics.ioWriteBytes,
  memoryBytes: metrics.memoryBytes,
  observedPeakRssBytes: metrics.observedPeakRssBytes,
  processCount: metrics.processCount,
  rssBytes: metrics.rssBytes,
  wallTimeMilliseconds: metrics.wallTimeMilliseconds,
});

const writeSnapshotMetricsInto = (
  destination: Buffer,
  offset: number,
  metrics: ProcessHostResourceMetrics,
): void => {
  if (metrics instanceof DecodedProcessHostResourceMetrics) {
    metrics.writeInto(destination, offset);
    return;
  }
  const metricBitmap = snapshotFields.reduce(
    (bitmap, field, index) =>
      metrics[field].state === "unavailable"
        ? bitmap
        : bitmap | (1n << BigInt(index)),
    0n,
  );
  destination.writeBigUInt64BE(metricBitmap, offset);
  snapshotFields.forEach((field) => {
    const metric = metrics[field];
    destination.writeBigUInt64BE(
      metric.state === "available"
        ? metric.value
        : BigInt(metricUnavailableReasonCodec.encode(metric.reason)),
      offset + 8 + snapshotFields.indexOf(field) * 8,
    );
  });
};

const validSnapshotPayload = (snapshot: ProcessHostSnapshotPayload): boolean =>
  (snapshot.capabilityBitmap & ~PROCESS_HOST_KNOWN_CAPABILITY_BITMAP) === 0n &&
  metricsMatchCapability(
    snapshot.target,
    snapshot.capabilityBitmap,
    targetMetricCapabilityBits,
  ) &&
  metricsMatchCapability(
    snapshot.host,
    snapshot.capabilityBitmap,
    hostMetricCapabilityBits,
  );

export const copyProcessHostSnapshotPayloadInto = (
  snapshot: ProcessHostSnapshotPayload,
  destination: Buffer,
  offset: number,
): void => {
  if (
    offset < 0 ||
    offset + PROCESS_HOST_SNAPSHOT_PAYLOAD_BYTES > destination.byteLength ||
    !validSnapshotPayload(snapshot)
  ) {
    throw failProcessHostProtocol("message_invalid");
  }
  destination.writeBigUInt64BE(snapshot.capabilityBitmap, offset);
  writeSnapshotMetricsInto(destination, offset + 8, snapshot.target);
  writeSnapshotMetricsInto(
    destination,
    offset + HOST_METRICS_OFFSET,
    snapshot.host,
  );
};

export const encodeProcessHostSnapshotPayload = (
  snapshot: ProcessHostSnapshotPayload,
): Buffer => {
  const destination = Buffer.allocUnsafe(PROCESS_HOST_SNAPSHOT_PAYLOAD_BYTES);
  copyProcessHostSnapshotPayloadInto(snapshot, destination, 0);
  return destination;
};

const readSnapshotMetrics = (
  reader: ProcessHostPayloadReader,
  compact: boolean,
): ProcessHostResourceMetrics => {
  const metricBitmap = reader.u64();
  if ((metricBitmap & ~SNAPSHOT_METRIC_BITMAP) !== 0n) {
    throw failProcessHostProtocol("message_invalid");
  }
  const decoded = new DecodedProcessHostResourceMetrics(
    metricBitmap,
    compact
      ? reader.ownedBytesView(SNAPSHOT_METRIC_VALUES_BYTES)
      : reader.bytes(SNAPSHOT_METRIC_VALUES_BYTES),
  );
  return compact ? decoded : materializeDecodedMetrics(decoded);
};

export const decodeProcessHostSnapshotPayload = (
  reader: ProcessHostPayloadReader,
  compact = false,
): ProcessHostSnapshotPayload => {
  const capabilityBitmap = reader.u64();
  if ((capabilityBitmap & ~PROCESS_HOST_KNOWN_CAPABILITY_BITMAP) !== 0n) {
    throw failProcessHostProtocol("message_invalid");
  }
  const target = readSnapshotMetrics(reader, compact);
  const host = readSnapshotMetrics(reader, compact);
  if (
    !metricsMatchCapability(
      target,
      capabilityBitmap,
      targetMetricCapabilityBits,
    ) ||
    !metricsMatchCapability(host, capabilityBitmap, hostMetricCapabilityBits)
  ) {
    throw failProcessHostProtocol("capability_invalid");
  }
  return { capabilityBitmap, host, target };
};

export const decodeStoredProcessHostSnapshotPayload = (
  payload: Buffer,
): ProcessHostSnapshotPayload => {
  if (payload.byteLength !== PROCESS_HOST_SNAPSHOT_PAYLOAD_BYTES) {
    throw failProcessHostProtocol("message_invalid");
  }
  const reader = new ProcessHostPayloadReader(payload);
  const snapshot = decodeProcessHostSnapshotPayload(reader);
  reader.finish();
  return snapshot;
};

const storedHostMetric = (
  payload: Buffer,
  index: number,
): ProcessHostMetricValue => {
  if (payload.byteLength !== PROCESS_HOST_SNAPSHOT_PAYLOAD_BYTES) {
    throw failProcessHostProtocol("message_invalid");
  }
  const bitmap = payload.readBigUInt64BE(HOST_METRICS_OFFSET);
  if ((bitmap & ~SNAPSHOT_METRIC_BITMAP) !== 0n) {
    throw failProcessHostProtocol("message_invalid");
  }
  return decodedSnapshotMetric(
    payload.readBigUInt64BE(HOST_METRIC_VALUES_OFFSET + index * 8),
    (bitmap & (snapshotMetricBits[index] ?? 0n)) !== 0n,
  );
};

export const decodeStoredHostSamplingMetrics = (
  payload: Buffer,
): ProcessHostSamplingMetrics => ({
  cpuTimeMilliseconds: storedHostMetric(payload, 0),
  fileDescriptorCount: storedHostMetric(payload, 5),
  observedPeakRssBytes: storedHostMetric(payload, 3),
});
