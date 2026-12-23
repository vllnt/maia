import {
  type Duration,
  Effect,
  type FileSystem,
  type Option,
  Ref,
  type Semaphore,
  Stream,
} from "effect";
import type * as SecureRandom from "effect/crypto/SecureRandom";

import type {
  ManagedProcess,
  ProcessResourceManagerService,
  ResolvedSkillsPackage,
} from "../../../runtime/process/resource/index.js";

/**
 * The stream bound the manager requires. The pinned CLI stops at 64 KiB through
 * a pipe, so this ceiling guards against a different CLI, never a normal run.
 */
export const MAX_OUTPUT_BYTES = 256 * 1024;

export type Context = {
  /** Inspects on the first Linux read; Option.none when the package fails the check. */
  readonly artifact: Effect.Effect<Option.Option<ResolvedSkillsPackage>>;
  readonly crypto: SecureRandom.SecureRandom["Service"];
  readonly environment: Readonly<Record<string, string>>;
  /** Set once a tree the manager could not confirm gone exists; the listing then stops starting the CLI. */
  readonly fenced: Ref.Ref<boolean>;
  readonly fileSystem: FileSystem.FileSystem;
  readonly manager: ProcessResourceManagerService;
  readonly platform: NodeJS.Platform;
  readonly readDenials: readonly string[];
  /** Reads run one at a time; the wait counts toward the deadline. */
  readonly reads: Semaphore.Semaphore;
  readonly timeout: Duration.Input;
};

export const LISTING_LIMITS = {
  maximumCpuTimeMilliseconds: 3000,
  maximumMemoryBytes: 256 * 1024 * 1024,
  maximumProcessCount: 8,
  maximumWallTimeMilliseconds: 3000,
} as const;

export const LISTING_STREAMS = {
  maximumDataChunkBytes: 16 * 1024,
  maximumPendingInputBytes: 1024,
  maximumPendingOutputBytes: MAX_OUTPUT_BYTES,
} as const;

/** Standard error drains and drops, up to this size. */
const MAX_ERROR_BYTES = 16 * 1024;

type Chunk = { readonly bytes: Uint8Array; readonly retain: boolean };

type Collected = {
  overflow: boolean;
  stderr: number;
  stdout: Buffer[];
  total: number;
};

/** Counts every byte of both streams. A pass over the cap marks overflow, keeps nothing more and ends the read. */
const account = (state: Collected, chunk: Chunk): void => {
  const total = state.total + chunk.bytes.byteLength;
  const stderr = state.stderr + (chunk.retain ? 0 : chunk.bytes.byteLength);
  if (total > MAX_OUTPUT_BYTES || stderr > MAX_ERROR_BYTES) {
    state.overflow = true;
    state.stdout = [];
    return;
  }
  state.total = total;
  state.stderr = stderr;
  if (chunk.retain) state.stdout.push(Buffer.from(chunk.bytes));
};

const collect = (process_: ManagedProcess) => {
  const state: Collected = { overflow: false, stderr: 0, stdout: [], total: 0 };
  return process_.standardOutput.pipe(
    Stream.map((bytes): Chunk => ({ bytes, retain: true })),
    Stream.merge(
      process_.standardError.pipe(
        Stream.map((bytes): Chunk => ({ bytes, retain: false })),
      ),
    ),
    Stream.tap((chunk) =>
      Effect.sync(() => {
        account(state, chunk);
      }),
    ),
    Stream.takeUntil(() => state.overflow),
    Stream.runDrain,
    Effect.as(state),
  );
};

/** Success needs a clean exit and a tree the manager confirms cleaned up. */
export const observe = (process_: ManagedProcess, fenced: Ref.Ref<boolean>) =>
  Effect.gen(function* () {
    if (process_.control !== "process") return { reason: "failed" } as const;
    const collected = yield* collect(process_);
    // A flood ends the process now; a normal run waits for its own exit.
    const exit = collected.overflow ? undefined : yield* process_.exit;
    const cleanup = yield* process_.terminate;
    if (cleanup.state !== "clean") {
      yield* Ref.set(fenced, true);
      return { reason: "failed" } as const;
    }
    if (collected.overflow) return { reason: "output_too_large" } as const;
    if (exit === undefined) return { reason: "failed" } as const;
    return exit.state === "exited" && exit.code === 0 && exit.signal === null
      ? ({ stdout: Buffer.concat(collected.stdout).toString("utf8") } as const)
      : ({ reason: "failed" } as const);
  });
