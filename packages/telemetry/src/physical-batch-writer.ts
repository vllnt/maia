export type PhysicalBatchWriterOptions<TBatch> = {
  readonly maxPendingBatches: number;
  readonly onFailure: () => void;
  readonly onRejected: (batch: TBatch) => void;
  readonly onSaturation: () => void;
  readonly reservedFinalBatches?: number;
  readonly write: (batch: TBatch) => Promise<void>;
};

export type PhysicalBatchPriority = "final" | "normal";

export type BoundedPhysicalBatchWriter<TBatch> = {
  readonly awaitIdle: () => Promise<void>;
  readonly closeAndAwaitIdle: () => Promise<void>;
  readonly enqueue: (
    batch: TBatch,
    priority?: PhysicalBatchPriority,
  ) => Promise<void> | void;
};

type PhysicalBatchWriterState = {
  accepting: boolean;
  pending: number;
  saturated: boolean;
  tail: Promise<void>;
};

const notifySafely = (notify: () => void): void => {
  try {
    notify();
  } catch {
    // A diagnostic callback must never break the physical writer chain.
  }
};

const resolveNormalLimit = <TBatch>(
  options: PhysicalBatchWriterOptions<TBatch>,
): number =>
  options.maxPendingBatches -
  Math.min(
    options.maxPendingBatches,
    Math.max(0, Math.floor(options.reservedFinalBatches ?? 0)),
  );

const rejectBatch = <TBatch>(
  options: PhysicalBatchWriterOptions<TBatch>,
  state: PhysicalBatchWriterState,
  batch: TBatch,
): void => {
  notifySafely(() => {
    options.onRejected(batch);
  });
  if (!state.saturated) notifySafely(options.onSaturation);
  state.saturated = true;
};

const trackBatch = <TBatch>(
  options: PhysicalBatchWriterOptions<TBatch>,
  state: PhysicalBatchWriterState,
  batch: TBatch,
): Promise<void> => {
  state.pending += 1;
  const queued = state.tail
    .then(() => options.write(batch))
    .catch(() => {
      notifySafely(options.onFailure);
    })
    .finally(() => {
      state.pending -= 1;
      if (state.pending < options.maxPendingBatches) state.saturated = false;
    });
  state.tail = queued;
  return queued;
};

const makeEnqueue = <TBatch>(
  options: PhysicalBatchWriterOptions<TBatch>,
  state: PhysicalBatchWriterState,
): BoundedPhysicalBatchWriter<TBatch>["enqueue"] => {
  const normalLimit = resolveNormalLimit(options);
  return (batch, priority = "normal") => {
    if (
      !state.accepting ||
      state.pending >= options.maxPendingBatches ||
      (priority === "normal" && state.pending >= normalLimit)
    ) {
      rejectBatch(options, state, batch);
      return;
    }
    return trackBatch(options, state, batch);
  };
};

const awaitIdle = async (state: PhysicalBatchWriterState): Promise<void> => {
  const observed = state.tail;
  await observed;
  if (observed !== state.tail) await awaitIdle(state);
};

export const makeBoundedPhysicalBatchWriter = <TBatch>(
  options: PhysicalBatchWriterOptions<TBatch>,
): BoundedPhysicalBatchWriter<TBatch> => {
  const state: PhysicalBatchWriterState = {
    accepting: true,
    pending: 0,
    saturated: false,
    tail: Promise.resolve(),
  };
  return {
    awaitIdle: () => awaitIdle(state),
    closeAndAwaitIdle: () => {
      state.accepting = false;
      return awaitIdle(state);
    },
    enqueue: makeEnqueue(options, state),
  };
};
