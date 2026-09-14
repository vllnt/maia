import { Context, Deferred, Effect, Layer, Semaphore } from "effect";

import { MANAGED_PI_WORKER_MAX_INPUT_BYTES } from "./protocol.js";

const version = "maia.agent-worker-operation/v1";
export class WorkerChannelError extends Error {
  readonly _tag = "WorkerChannelError";
  constructor(
    readonly code:
      "busy" | "closed" | "invalid_frame" | "timeout" | "write_failed",
  ) {
    super(`Worker operation channel: ${code}.`);
  }
}

export class WorkerLineOutput extends Context.Service<
  WorkerLineOutput,
  {
    readonly write: (line: string) => Effect.Effect<void, WorkerChannelError>;
  }
>()("maia/WorkerLineOutput") {}

// A single sink serializes ordinary events and operation requests alike.
export const workerLineOutputLayer = (
  write: (line: string) => Effect.Effect<void, WorkerChannelError>,
) =>
  Layer.effect(
    WorkerLineOutput,
    Effect.gen(function* () {
      const permit = yield* Semaphore.make(1);
      return { write: (line: string) => permit.withPermit(write(line)) };
    }),
  );

type Pending = {
  readonly id: string;
  readonly reply: Deferred.Deferred<unknown, WorkerChannelError>;
};
const makeOwner = Effect.gen(function* () {
  const stopped = yield* Deferred.make<never, WorkerChannelError>();
  const state: { closed: boolean; pending?: Pending; sequence: number } = {
    closed: false,
    sequence: 0,
  };
  const close = Effect.gen(function* () {
    state.closed = true;
    const current = state.pending;
    delete state.pending;
    if (current)
      yield* Deferred.fail(current.reply, new WorkerChannelError("closed"));
    yield* Deferred.fail(stopped, new WorkerChannelError("closed"));
  });
  yield* Effect.addFinalizer(() => close);
  return { close, state, stopped };
});
type Owner = Effect.Success<typeof makeOwner>;

const encodeRequest = (body: Readonly<Record<string, unknown>>, id: string) =>
  Effect.try({
    catch: () => new WorkerChannelError("invalid_frame"),
    try: () => {
      const line = JSON.stringify({
        ...body,
        requestId: id,
        schemaVersion: version,
      });
      if (Buffer.byteLength(line, "utf8") > 1024)
        throw new WorkerChannelError("invalid_frame");
      return `${line}\n`;
    },
  });

const requestOperation =
  (owner: Owner, output: WorkerLineOutput["Service"]) =>
  (body: Readonly<Record<string, unknown>>) =>
    Effect.gen(function* () {
      const reply = yield* Deferred.make<unknown, WorkerChannelError>();
      if (owner.state.closed)
        return yield* Effect.fail(new WorkerChannelError("closed"));
      if (owner.state.pending)
        return yield* Effect.fail(new WorkerChannelError("busy"));
      const id = `operation-${String(++owner.state.sequence)}`;
      // Reserve before running any transport effects.
      owner.state.pending = { id, reply };
      return yield* encodeRequest(body, id).pipe(
        Effect.flatMap(output.write),
        Effect.andThen(Deferred.await(reply)),
        Effect.raceFirst(Deferred.await(owner.stopped)),
        Effect.timeoutOrElse({
          duration: "5 seconds",
          orElse: () => Effect.fail(new WorkerChannelError("timeout")),
        }),
        Effect.ensuring(
          Effect.sync(() => {
            if (owner.state.pending?.id === id) delete owner.state.pending;
          }),
        ),
      );
    });

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const decodeInput = (line: string) =>
  Effect.try({
    catch: () => new WorkerChannelError("invalid_frame"),
    try: () => {
      if (
        Buffer.byteLength(line, "utf8") > MANAGED_PI_WORKER_MAX_INPUT_BYTES ||
        line.includes("\n") ||
        line.includes("\r")
      )
        throw new WorkerChannelError("invalid_frame");
      return JSON.parse(line) as unknown;
    },
  });
const acceptReply = (owner: Owner) => (line: string) =>
  Effect.gen(function* () {
    const value = yield* decodeInput(line);
    if (!record(value) || value.schemaVersion !== version) return false;
    if (
      typeof value.requestId !== "string" ||
      !Object.hasOwn(value, "result") ||
      Object.keys(value).some(
        (key) => !["requestId", "result", "schemaVersion"].includes(key),
      )
    ) {
      return yield* Effect.fail(new WorkerChannelError("invalid_frame"));
    }
    const current = owner.state.pending;
    if (!owner.state.closed && current?.id === value.requestId)
      yield* Deferred.succeed(current.reply, value.result);
    return true;
  });

// This port checks framing and correlation. Node owns every business schema.
export const makeWorkerOperationChannel = Effect.gen(function* () {
  const output = yield* WorkerLineOutput;
  const owner = yield* makeOwner;
  return {
    accept: acceptReply(owner),
    close: owner.close,
    request: requestOperation(owner, output),
  };
});
export type WorkerOperationPort = Pick<
  Effect.Success<typeof makeWorkerOperationChannel>,
  "request"
>;

const decodeFrame = (buffer: Uint8Array) =>
  new TextDecoder("utf-8", { fatal: true }).decode(buffer);
const appendChunk = (
  chunk: Uint8Array,
  append: (byte: number, lines: string[]) => void,
) => {
  const lines: string[] = [];
  chunk.forEach((byte) => {
    append(byte, lines);
  });
  return lines;
};

// Incremental byte framing stores at most 65536 JSON bytes, excluding LF.
// Decoding complete frames preserves split UTF-8 code points.
export const makeWorkerInputFramer = () => {
  const buffer = Buffer.alloc(MANAGED_PI_WORKER_MAX_INPUT_BYTES);
  let size = 0;
  let failed = false;
  const append = (byte: number, lines: string[]) => {
    if (byte === 10) {
      lines.push(decodeFrame(buffer.subarray(0, size)));
      size = 0;
    } else {
      if (size === buffer.length) throw new WorkerChannelError("invalid_frame");
      buffer[size++] = byte;
    }
  };
  return {
    end: () => {
      failed = true;
      if (size !== 0) throw new WorkerChannelError("invalid_frame");
    },
    push: (chunk: Uint8Array): readonly string[] => {
      if (failed) throw new WorkerChannelError("closed");
      try {
        return appendChunk(chunk, append);
      } catch {
        failed = true;
        throw new WorkerChannelError("invalid_frame");
      }
    },
  };
};
