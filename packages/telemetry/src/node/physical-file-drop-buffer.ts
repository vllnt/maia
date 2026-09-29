type DropSnapshot = {
  readonly batches: number;
  readonly bytes: number;
  readonly records: number;
};

type DropState = {
  batches: number;
  bytes: number;
  records: number;
};

const physicalDropRecord = (snapshot: DropSnapshot): string =>
  JSON.stringify({
    annotations: {
      droppedBatches: snapshot.batches,
      droppedBytes: snapshot.bytes,
      droppedRecords: snapshot.records,
    },
    component: "telemetry",
    level: "WARN",
    message: "maia.telemetry.file_queue_saturated",
    recordType: "log",
    schemaVersion: "maia.observability/v1alpha1",
    timestamp: new Date().toISOString(),
  });

const snapshotFrom = (state: DropState): DropSnapshot => ({
  batches: state.batches,
  bytes: state.bytes,
  records: state.records,
});

export const makePhysicalFileDropBuffer = () => {
  const state: DropState = { batches: 0, bytes: 0, records: 0 };

  return {
    record(lines: readonly string[]): void {
      state.batches += 1;
      state.bytes += lines.reduce(
        (total, line) => total + Buffer.byteLength(line),
        0,
      );
      state.records += lines.length;
    },
    async write(
      lines: readonly string[],
      append: (batch: readonly string[]) => Promise<void>,
    ): Promise<void> {
      const snapshot = snapshotFrom(state);
      await append(
        snapshot.records === 0
          ? lines
          : [physicalDropRecord(snapshot), ...lines],
      );
      state.batches = Math.max(0, state.batches - snapshot.batches);
      state.bytes = Math.max(0, state.bytes - snapshot.bytes);
      state.records = Math.max(0, state.records - snapshot.records);
    },
  };
};
