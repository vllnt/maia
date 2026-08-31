import { isTerminalRendererOutputBatchAllowed } from "./terminal-renderer-policy.ts";

export type TerminalOutputWriter = {
  readonly write: (chunk: Uint8Array, onWritten: () => void) => void;
};

export type TerminalOutputQueue = {
  readonly dispose: () => void;
  readonly enqueue: (chunks: readonly Uint8Array[]) => boolean;
};

type TerminalOutputQueueState = {
  disposed: boolean;
  pending: Uint8Array[];
  pendingBytes: number;
  writing: boolean;
};

const drainTerminalOutputQueue = (
  state: TerminalOutputQueueState,
  writer: TerminalOutputWriter,
): void => {
  if (state.disposed || state.writing) return;
  const next = state.pending.shift();
  if (next === undefined) return;
  state.writing = true;
  writer.write(next, () => {
    if (state.disposed) return;
    state.pendingBytes -= next.byteLength;
    state.writing = false;
    drainTerminalOutputQueue(state, writer);
  });
};

const disposeTerminalOutputQueue = (state: TerminalOutputQueueState): void => {
  state.disposed = true;
  state.pending.splice(0);
  state.pendingBytes = 0;
  state.writing = false;
};

const enqueueTerminalOutput = (
  state: TerminalOutputQueueState,
  writer: TerminalOutputWriter,
  chunks: readonly Uint8Array[],
): boolean => {
  if (state.disposed) return false;
  const nextBytes = chunks.reduce(
    (total, chunk) => total + chunk.byteLength,
    state.pendingBytes,
  );
  const nextItems =
    state.pending.length + (state.writing ? 1 : 0) + chunks.length;
  if (
    !isTerminalRendererOutputBatchAllowed({
      bytes: nextBytes,
      items: nextItems,
    })
  ) {
    return false;
  }
  state.pending.push(...chunks);
  state.pendingBytes = nextBytes;
  drainTerminalOutputQueue(state, writer);
  return true;
};

export const createTerminalOutputQueue = (
  writer: TerminalOutputWriter,
): TerminalOutputQueue => {
  const state: TerminalOutputQueueState = {
    disposed: false,
    pending: [],
    pendingBytes: 0,
    writing: false,
  };
  return {
    dispose: () => {
      disposeTerminalOutputQueue(state);
    },
    enqueue: (chunks) => enqueueTerminalOutput(state, writer, chunks),
  };
};
