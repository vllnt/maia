import {
  MAX_TURN_ATTACHMENT_BYTES,
  MAX_TURN_INPUT_BYTES,
} from "@maiaos/protocol";
import {
  Cause,
  Effect,
  Option,
  Queue,
  Schema,
  type Scope,
  Stream,
} from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";
import {
  describeProcessExit,
  type ManagedOrdinaryProcess,
  type ManagedProcess,
  type ManagedProcessExit,
  type ManagedProcessInput,
  type ProcessResourceManagerService,
  type ProcessResourceOwner,
  processResourcePolicy,
} from "../../../runtime/process/resource/contract/index.js";

import { codexProbePolicy } from "./policy.js";
import {
  codexInitializeRequest,
  type CodexInitializeResult,
  codexPostInitializeRecords,
  parseCodexExecutableVersion,
  parseCodexInitializeResponse,
  requireCodexAccountReadResponse,
} from "./protocol.js";

const noOperation = (): void => undefined;
const newlineByte = 10;
const maximumCodexInputRecords = 64;

const codexResourceLimits = {
  maximumCpuTimeMilliseconds: 60 * 60 * 1000,
  maximumMemoryBytes: 2 * 1024 * 1024 * 1024,
  maximumProcessCount: 64,
  maximumWallTimeMilliseconds: 65 * 60 * 1000,
} as const;

const codexStreamLimits = {
  maximumDataChunkBytes: 16 * 1024,
  maximumPendingInputBytes: 64 * 1024,
  maximumPendingOutputBytes: processResourcePolicy.maximumPendingOutputBytes,
} as const;

/**
 * The bytes the transport's input queue holds before the writer hands them to
 * the process. It fits one `turn/start` carrying the largest turn the Node
 * admits, with headroom for the records around it: the text and attachments at
 * their caps, each byte at most 6 once JSON escapes it (`\u0001`).
 */
const maximumQueuedCodexInputBytes =
  6 * (MAX_TURN_INPUT_BYTES + MAX_TURN_ATTACHMENT_BYTES) + 64 * 1024;

export type CodexProbeFailureReason =
  "executable_not_found" | "handshake_failed" | "protocol_invalid";

export class CodexProbeFailure extends Error {
  constructor(readonly reason: CodexProbeFailureReason) {
    super(reason);
    this.name = "CodexProbeFailure";
  }
}

export type CodexCommand = {
  readonly executable: string;
  readonly handleCleanupFailure?: CleanupFailureHandler;
  readonly prefixArguments: readonly string[];
  readonly workingDirectory: string;
};

export type CodexProcessOwner = ProcessResourceOwner & {
  readonly commandId: string;
  readonly kind: "codex-probe";
};

export type CleanupFailureHandler = (
  failure: NodeRuntimeError,
) => Effect.Effect<void>;

export type CodexOwnedProcess = {
  readonly handleCleanupFailure: CleanupFailureHandler;
  readonly process: ManagedOrdinaryProcess;
  readonly transport: CodexJsonLineTransport;
};

export type CodexHandshakeResult = CodexInitializeResult & {
  readonly executableVersion: string;
};

const codexProbeEnvironment = (): NodeJS.ProcessEnv => {
  const environment: NodeJS.ProcessEnv = {};
  const keys = [
    "CODEX_HOME",
    "HOME",
    "LANG",
    "LC_ALL",
    "LOCALAPPDATA",
    "PATH",
    "SystemRoot",
    "TEMP",
    "TMP",
    "TMPDIR",
    "USERPROFILE",
  ] as const;
  keys.forEach((key) => {
    const value = process.env[key];
    if (value !== undefined) environment[key] = value;
  });
  return environment;
};

const escalateCleanupFailure: CleanupFailureHandler = (failure) =>
  Effect.logFatal(
    "maia.node.codex_process_cleanup_failed",
    new Map<string, unknown>([["code", failure.code]]),
  ).pipe(
    Effect.andThen(
      Effect.sync(() => {
        try {
          process.kill(process.pid, "SIGTERM");
        } catch {
          // The fatal local diagnostic already records the failed escalation.
        }
      }),
    ),
  );

const makeCleanupFailureHandler = (
  command: CodexCommand,
): CleanupFailureHandler => {
  const handle = command.handleCleanupFailure ?? escalateCleanupFailure;
  let handled = false;
  return (failure) =>
    Effect.suspend(() => {
      if (handled) return Effect.void;
      handled = true;
      return handle(failure);
    });
};

export class ProcessObserver<TValue> {
  readonly #resume: (effect: Effect.Effect<TValue, CodexProbeFailure>) => void;
  #settled = false;

  constructor(
    resume: (effect: Effect.Effect<TValue, CodexProbeFailure>) => void,
    private readonly onFinish: () => void = noOperation,
  ) {
    this.#resume = resume;
  }

  get settled(): boolean {
    return this.#settled;
  }

  finish(effect: Effect.Effect<TValue, CodexProbeFailure>): void {
    if (this.#settled) return;
    this.#settled = true;
    this.onFinish();
    this.#resume(effect);
  }
}

const releaseOwned = Effect.fn("CodexProbe.releaseProcess")(function* (
  owned: CodexOwnedProcess,
) {
  const cleanup = yield* owned.process.terminate;
  if (cleanup.state !== "clean") {
    const failure = makeNodeRuntimeError(
      "resource_cleanup_failed",
      "The Codex process tree cleanup outcome is unknown.",
    );
    yield* owned.handleCleanupFailure(failure);
    return yield* Effect.fail(failure);
  }
});

export type CodexTransportFailureReason =
  | "executable_not_found"
  | "input_limit_exceeded"
  | "output_limit_exceeded"
  | "protocol_invalid"
  | "runtime_exited";

export class CodexTransportFailure extends Error {
  /** How the app-server ended, in Maia's words, when it exited. */
  readonly exit: string | undefined;

  constructor(
    readonly reason: CodexTransportFailureReason,
    exit?: ManagedProcessExit,
    /** True when the record was invalid because the process ended in the middle of it. */
    readonly processEnded = false,
  ) {
    super(reason);
    this.name = "CodexTransportFailure";
    this.exit = exit === undefined ? exit : describeProcessExit(exit);
  }
}

export type CodexTransportFailureEffect = Effect.Effect<
  never,
  CodexTransportFailure
>;

export type CodexJsonRecordDisposition = "consume" | "defer";

export type CodexJsonRouteRegistration = {
  readonly release: () => void;
};

type CodexJsonRecord = {
  readonly chunkIds: readonly number[];
  readonly rawBytes: number;
  readonly value: unknown;
};

export type CodexJsonRouteOptions = {
  readonly maximumBytes: number;
  readonly maximumChunks: number;
  readonly maximumRecords: number;
  readonly onFailure: (failure: CodexTransportFailureEffect) => void;
  readonly onRecord: (value: unknown) => CodexJsonRecordDisposition;
  readonly outputFailureReason: Extract<
    CodexTransportFailureReason,
    "output_limit_exceeded" | "protocol_invalid"
  >;
};

type CodexTransportOutcome =
  | { readonly defect: unknown; readonly kind: "defect" }
  | { readonly failure: CodexTransportFailure; readonly kind: "failure" };

const transportOutcomeEffect = (
  outcome: CodexTransportOutcome,
): CodexTransportFailureEffect =>
  outcome.kind === "failure"
    ? Effect.fail(outcome.failure)
    : Effect.die(outcome.defect);

class CodexJsonRouteBudget {
  #bytes = 0;
  readonly #chunkIds = new Set<number>();
  #records = 0;

  constructor(private readonly options: CodexJsonRouteOptions) {}

  acceptRecord(record: CodexJsonRecord): boolean {
    this.#bytes += record.rawBytes;
    this.#records += 1;
    record.chunkIds.forEach((chunkId) => this.#chunkIds.add(chunkId));
    return this.withinBounds();
  }

  acceptStderr(chunkId: number, rawBytes: number): boolean {
    this.#bytes += rawBytes;
    this.#chunkIds.add(chunkId);
    return this.withinBounds();
  }

  acceptsPartial(rawBytes: number, chunkCount: number): boolean {
    return (
      this.#bytes + rawBytes <= this.options.maximumBytes &&
      this.#chunkIds.size + chunkCount <= this.options.maximumChunks
    );
  }

  private withinBounds(): boolean {
    return (
      this.#bytes <= this.options.maximumBytes &&
      this.#chunkIds.size <= this.options.maximumChunks &&
      this.#records <= this.options.maximumRecords
    );
  }
}

type ActiveCodexJsonRoute = {
  readonly budget: CodexJsonRouteBudget;
  readonly options: CodexJsonRouteOptions;
  released: boolean;
};

const idleRouteOptions: CodexJsonRouteOptions = {
  maximumBytes: codexProbePolicy.maximumIdleOutputBytes,
  maximumChunks: codexProbePolicy.maximumIdleOutputChunks,
  maximumRecords: codexProbePolicy.maximumIdleOutputRecords,
  onFailure: noOperation,
  onRecord: () => "defer",
  outputFailureReason: "output_limit_exceeded",
};

/**
 * Owns App Server stdout for the full child-process scope. Parsed values move
 * through one synchronous route at a time; values produced without a route are
 * retained in a hard-bounded idle queue for the next phase.
 */
export class CodexJsonLineTransport {
  #active: ActiveCodexJsonRoute | undefined;
  #chunkId = 0;
  #idleBudget = new CodexJsonRouteBudget(idleRouteOptions);
  readonly #idleRecords: CodexJsonRecord[] = [];
  #outcome: CodexTransportOutcome | undefined;
  readonly #pendingChunkIds = new Set<number>();
  readonly #pendingParts: Buffer[] = [];
  #pendingRawBytes = 0;
  #released = false;
  readonly #waiters = new Set<(effect: CodexTransportFailureEffect) => void>();

  constructor(private readonly offerInput: (bytes: Uint8Array) => boolean) {}

  acceptRuntimeExit(exit?: ManagedProcessExit): void {
    if (!this.finalizePending(exit)) return;
    this.fail(new CodexTransportFailure("runtime_exited", exit));
  }

  acceptRuntimeFailure(): boolean {
    if (this.#outcome !== undefined) return false;
    this.fail(new CodexTransportFailure("runtime_exited"));
    return true;
  }

  acceptStderr(bytes: Uint8Array): void {
    if (this.#outcome !== undefined) return;
    const chunkId = (this.#chunkId += 1);
    const route = this.#active;
    const accepted =
      route === undefined
        ? this.#idleBudget.acceptStderr(chunkId, bytes.byteLength)
        : route.budget.acceptStderr(chunkId, bytes.byteLength);
    if (!accepted) {
      this.fail(
        new CodexTransportFailure(
          route?.options.outputFailureReason ??
            idleRouteOptions.outputFailureReason,
        ),
      );
    }
  }

  acceptStdout(bytes: Uint8Array): void {
    if (this.#outcome !== undefined) return;
    const chunkId = (this.#chunkId += 1);
    this.consumeStdoutChunk(Buffer.from(bytes), chunkId, 0);
  }

  failure(): Effect.Effect<never, CodexTransportFailure> {
    return Effect.callback<never, CodexTransportFailure>((resume) => {
      if (this.#outcome !== undefined) {
        resume(transportOutcomeEffect(this.#outcome));
        return;
      }
      this.#waiters.add(resume);
      return Effect.sync(() => {
        this.#waiters.delete(resume);
      });
    });
  }

  register(options: CodexJsonRouteOptions): CodexJsonRouteRegistration {
    if (this.#active !== undefined) {
      throw new Error("The Codex JSON transport already has an active route.");
    }
    const route: ActiveCodexJsonRoute = {
      budget: new CodexJsonRouteBudget(options),
      options,
      released: false,
    };
    this.#active = route;
    if (this.#outcome === undefined) {
      this.drainIdle(route);
    } else {
      options.onFailure(transportOutcomeEffect(this.#outcome));
    }
    return {
      release: () => {
        if (route.released) return;
        route.released = true;
        if (this.#active === route) this.#active = undefined;
      },
    };
  }

  release(): void {
    if (this.#released) return;
    this.#released = true;
    this.#active = undefined;
    this.#waiters.clear();
  }

  write(record: string): void {
    const accepted = this.offerInput(Buffer.from(`${record}\n`, "utf8"));
    if (!accepted) {
      this.fail(new CodexTransportFailure("input_limit_exceeded"));
    }
  }

  private acceptIdle(record: CodexJsonRecord): void {
    if (!this.#idleBudget.acceptRecord(record)) {
      this.fail(
        new CodexTransportFailure(idleRouteOptions.outputFailureReason),
      );
      return;
    }
    this.#idleRecords.push(record);
  }

  private acceptRecord(record: CodexJsonRecord): void {
    const route = this.#active;
    if (route === undefined) {
      this.acceptIdle(record);
      return;
    }
    if (!route.budget.acceptRecord(record)) {
      this.fail(new CodexTransportFailure(route.options.outputFailureReason));
      return;
    }
    let disposition: CodexJsonRecordDisposition;
    try {
      disposition = route.options.onRecord(record.value);
    } catch (error) {
      this.failObservation(error);
      return;
    }
    if (disposition === "defer") this.acceptIdle(record);
  }

  private decodeRecord(bytes: Buffer): unknown {
    let line: string;
    try {
      line = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch (error) {
      if (error instanceof TypeError) {
        throw new CodexTransportFailure("protocol_invalid");
      }
      throw error;
    }
    try {
      return JSON.parse(line);
    } catch (error) {
      if (error instanceof SyntaxError) {
        throw new CodexTransportFailure("protocol_invalid");
      }
      throw error;
    }
  }

  private canDrain(route: ActiveCodexJsonRoute): boolean {
    return (
      this.#outcome === undefined && this.#active === route && !route.released
    );
  }

  private drainIdle(route: ActiveCodexJsonRoute): void {
    if (this.#idleRecords.length === 0) {
      this.#idleBudget = new CodexJsonRouteBudget(idleRouteOptions);
      return;
    }
    const records = this.#idleRecords.splice(0);
    const deferred: CodexJsonRecord[] = [];
    let processed = 0;
    records.some((record) => {
      if (!this.canDrain(route)) return true;
      if (!route.budget.acceptRecord(record)) {
        this.fail(new CodexTransportFailure(route.options.outputFailureReason));
        return true;
      }
      processed += 1;
      let disposition: CodexJsonRecordDisposition;
      try {
        disposition = route.options.onRecord(record.value);
      } catch (error) {
        this.failObservation(error);
        return true;
      }
      if (disposition === "defer") deferred.push(record);
      return false;
    });
    this.#idleRecords.unshift(...deferred, ...records.slice(processed));
    this.rebuildIdleBudget();
  }

  private fail(failure: CodexTransportFailure): void {
    this.finish({ failure, kind: "failure" });
  }

  private failDefect(defect: unknown): void {
    this.finish({ defect, kind: "defect" });
  }

  private failObservation(error: unknown): void {
    if (error instanceof CodexTransportFailure) {
      this.fail(error);
      return;
    }
    if (error instanceof CodexProbeFailure) {
      this.fail(new CodexTransportFailure("protocol_invalid"));
      return;
    }
    this.failDefect(error);
  }

  /** A record the process left unfinished is invalid, and the process ended too. */
  private finalizePending(exit?: ManagedProcessExit): boolean {
    if (this.#pendingRawBytes === 0) return true;
    this.fail(new CodexTransportFailure("protocol_invalid", exit, true));
    return false;
  }

  private finish(outcome: CodexTransportOutcome): void {
    if (this.#outcome !== undefined) return;
    this.#outcome = outcome;
    const effect = transportOutcomeEffect(outcome);
    this.#active?.options.onFailure(effect);
    this.#waiters.forEach((resume) => {
      resume(effect);
    });
    this.#waiters.clear();
  }

  private partialWithinBounds(): boolean {
    const budget = this.#active?.budget ?? this.#idleBudget;
    return budget.acceptsPartial(
      this.#pendingRawBytes,
      this.#pendingChunkIds.size,
    );
  }

  private rebuildIdleBudget(): void {
    this.#idleBudget = new CodexJsonRouteBudget(idleRouteOptions);
    this.#idleRecords.every((record) => {
      if (this.#idleBudget.acceptRecord(record)) return true;
      this.fail(
        new CodexTransportFailure(idleRouteOptions.outputFailureReason),
      );
      return false;
    });
  }

  private recordWithinAbsoluteBounds(
    rawBytes: number,
    chunkCount: number,
  ): boolean {
    const options = this.#active?.options ?? idleRouteOptions;
    return (
      rawBytes <= options.maximumBytes && chunkCount <= options.maximumChunks
    );
  }

  private appendPartial(remainder: Buffer, chunkId: number): void {
    if (remainder.byteLength > 0) {
      this.#pendingParts.push(Buffer.from(remainder));
      this.#pendingRawBytes += remainder.byteLength;
      this.#pendingChunkIds.add(chunkId);
    }
    if (this.partialWithinBounds()) return;
    this.fail(new CodexTransportFailure(this.outputFailureReason()));
  }

  private consumeStdoutChunk(
    chunk: Buffer,
    chunkId: number,
    offset: number,
  ): void {
    if (offset >= chunk.byteLength || this.#outcome !== undefined) return;
    const newline = chunk.indexOf(newlineByte, offset);
    if (newline === -1) {
      this.appendPartial(chunk.subarray(offset), chunkId);
      return;
    }
    this.processRecordSegment(chunk.subarray(offset, newline), chunkId);
    this.consumeStdoutChunk(chunk, chunkId, newline + 1);
  }

  private outputFailureReason(): Extract<
    CodexTransportFailureReason,
    "output_limit_exceeded" | "protocol_invalid"
  > {
    return (
      this.#active?.options.outputFailureReason ??
      idleRouteOptions.outputFailureReason
    );
  }

  private processRecordSegment(segment: Buffer, chunkId: number): void {
    const bytes =
      this.#pendingParts.length === 0
        ? segment
        : Buffer.concat([...this.#pendingParts, segment]);
    const chunkIds = [...this.#pendingChunkIds, chunkId];
    this.#pendingParts.length = 0;
    this.#pendingRawBytes = 0;
    this.#pendingChunkIds.clear();
    const rawBytes = bytes.byteLength + 1;
    if (!this.recordWithinAbsoluteBounds(rawBytes, chunkIds.length)) {
      this.fail(new CodexTransportFailure(this.outputFailureReason()));
      return;
    }
    try {
      this.acceptRecord({
        chunkIds,
        rawBytes,
        value: this.decodeRecord(bytes),
      });
    } catch (error) {
      if (error instanceof CodexTransportFailure) this.fail(error);
      else this.failDefect(error);
    }
  }
}

type CodexInputState = { pendingBytes: number; released: boolean };

const missingCodexInput = () =>
  Effect.fail(
    makeNodeRuntimeError(
      "transport_failed",
      "The managed Codex process did not expose bounded standard input.",
    ),
  );

const offerCodexInput = (
  pendingInput: Queue.Queue<Uint8Array>,
  state: CodexInputState,
  bytes: Uint8Array,
): boolean => {
  if (
    state.released ||
    state.pendingBytes + bytes.byteLength > maximumQueuedCodexInputBytes
  ) {
    return false;
  }
  state.pendingBytes += bytes.byteLength;
  if (Queue.offerUnsafe(pendingInput, bytes)) return true;
  state.pendingBytes -= bytes.byteLength;
  return false;
};

const acceptRuntimeFailure = (
  transport: CodexJsonLineTransport,
  failure?: NodeRuntimeError,
) =>
  Effect.sync(() => transport.acceptRuntimeFailure()).pipe(
    Effect.flatMap((first) =>
      first && failure !== undefined
        ? Effect.logWarning(
            "maia.node.codex_transport_failed",
            new Map<string, unknown>([
              ["failureCode", failure.code],
              ["failureMessage", failure.message],
            ]),
          )
        : Effect.void,
    ),
  );

/**
 * Writes one record in order, in chunks no larger than the process input
 * takes at once: the process host refuses a larger chunk, and a turn with an
 * image is a record of tens of kilobytes.
 */
const writeCodexRecord = (input: ManagedProcessInput, bytes: Uint8Array) =>
  Effect.forEach(
    Array.from(
      {
        length: Math.ceil(
          bytes.byteLength / codexStreamLimits.maximumDataChunkBytes,
        ),
      },
      (_, index) =>
        bytes.subarray(
          index * codexStreamLimits.maximumDataChunkBytes,
          (index + 1) * codexStreamLimits.maximumDataChunkBytes,
        ),
    ),
    (chunk) => input.write(chunk),
    { discard: true },
  );

const runCodexInputWriter = (context: {
  readonly input: ManagedProcessInput;
  readonly pendingInput: Queue.Queue<Uint8Array>;
  readonly state: CodexInputState;
  readonly transport: CodexJsonLineTransport;
}) =>
  Effect.forever(
    Queue.take(context.pendingInput).pipe(
      Effect.flatMap((bytes) =>
        writeCodexRecord(context.input, bytes).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              context.state.pendingBytes -= bytes.byteLength;
            }),
          ),
        ),
      ),
    ),
  ).pipe(
    Effect.catch((error) => acceptRuntimeFailure(context.transport, error)),
  );

const consumeCodexOutput = (
  stream: ManagedProcess["standardOutput"],
  accept: (bytes: Uint8Array) => void,
  transport: CodexJsonLineTransport,
) =>
  Stream.runForEach(stream, (bytes) =>
    Effect.sync(() => {
      accept(bytes);
    }),
  ).pipe(Effect.catch((error) => acceptRuntimeFailure(transport, error)));

const consumeCodexStdout = (
  process_: ManagedProcess,
  transport: CodexJsonLineTransport,
) =>
  consumeCodexOutput(
    process_.standardOutput,
    (bytes) => {
      transport.acceptStdout(bytes);
    },
    transport,
  );

const consumeCodexStderr = (
  process_: ManagedProcess,
  transport: CodexJsonLineTransport,
) =>
  consumeCodexOutput(
    process_.standardError,
    (bytes) => {
      transport.acceptStderr(bytes);
    },
    transport,
  );

/** How long closed output waits for the exit, so the failure can say how Codex ended. */
const EXIT_REPORT_GRACE = "1 second";

const superviseCodexOutput = (
  process_: ManagedProcess,
  transport: CodexJsonLineTransport,
) =>
  Effect.all(
    [
      consumeCodexStdout(process_, transport),
      consumeCodexStderr(process_, transport),
    ],
    { concurrency: 2, discard: true },
  ).pipe(
    Effect.matchEffect({
      onFailure: (error) => acceptRuntimeFailure(transport, error),
      onSuccess: () =>
        process_.exit.pipe(
          Effect.timeoutOption(EXIT_REPORT_GRACE),
          Effect.option,
          Effect.map((exit) =>
            Option.flatten(exit).pipe(Option.getOrUndefined),
          ),
          Effect.flatMap((exit) =>
            Effect.sync(() => {
              transport.acceptRuntimeExit(exit);
            }),
          ),
        ),
    }),
  );

const superviseCodexExit = (
  process_: ManagedProcess,
  transport: CodexJsonLineTransport,
) =>
  process_.exit.pipe(
    Effect.matchEffect({
      onFailure: (error) => acceptRuntimeFailure(transport, error),
      onSuccess: (exit) =>
        exit.state === "failed" && exit.hostFailure !== undefined
          ? acceptRuntimeFailure(
              transport,
              makeNodeRuntimeError(
                "transport_failed",
                `The Codex process host reported ${exit.hostFailure.phase}/${exit.hostFailure.code}: ${exit.hostFailure.diagnostic}.`,
              ),
            )
          : Effect.sync(() => {
              transport.acceptRuntimeExit(exit);
            }),
    }),
  );

/** The JSON-line transport over one managed Codex process's streams. */
export const makeCodexTransport = Effect.fn("CodexTransport.make")(function* (
  process_: ManagedOrdinaryProcess,
) {
  const input = process_.standardInput;
  if (input === undefined) return yield* missingCodexInput();
  const pendingInput = yield* Queue.bounded<Uint8Array>(
    maximumCodexInputRecords,
  );
  const state: CodexInputState = { pendingBytes: 0, released: false };
  const transport = new CodexJsonLineTransport((bytes) =>
    offerCodexInput(pendingInput, state, bytes),
  );
  yield* Effect.forkScoped(
    runCodexInputWriter({ input, pendingInput, state, transport }),
  );
  yield* Effect.forkScoped(superviseCodexOutput(process_, transport));
  yield* Effect.forkScoped(superviseCodexExit(process_, transport));
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      state.released = true;
      transport.release();
    }).pipe(Effect.andThen(Queue.shutdown(pendingInput))),
  );
  return transport;
});

const codexLaunchRequest = (
  command: CodexCommand,
  owner: CodexProcessOwner,
) => ({
  arguments_: [
    ...command.prefixArguments,
    "app-server",
    "--stdio",
    "--disable",
    "plugins",
    "--disable",
    "apps",
  ],
  environment: codexProbeEnvironment(),
  executable: command.executable,
  limits: codexResourceLimits,
  owner,
  standardInput: "pipe" as const,
  streamLimits: codexStreamLimits,
  workingDirectory: command.workingDirectory,
});

const acquireCodexAppServerProcess = Effect.fn(
  "CodexTransport.acquireAppServer",
)(function* (
  manager: ProcessResourceManagerService,
  command: CodexCommand,
  owner: CodexProcessOwner,
): Effect.fn.Return<CodexOwnedProcess, NodeRuntimeError, Scope.Scope> {
  const process_ = yield* manager.spawn(codexLaunchRequest(command, owner));
  if (process_.control !== "process") {
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "transport_failed",
        "The Codex process received an invalid Terminal control authority.",
      ),
    );
  }
  const transport = yield* makeCodexTransport(process_);
  const owned: CodexOwnedProcess = {
    handleCleanupFailure: makeCleanupFailureHandler(command),
    process: process_,
    transport,
  };
  yield* Effect.addFinalizer(() => releaseOwned(owned).pipe(Effect.orDie));
  return owned;
});

export type CodexSessionOwner = ProcessResourceOwner & {
  readonly commandId: string;
  readonly kind: "codex-session";
  readonly sessionId: string;
  readonly workspaceId: string;
};

export type CodexSessionLaunch = {
  readonly arguments_: readonly string[];
  readonly environment: NodeJS.ProcessEnv;
  readonly executable: string;
  /** The tree's memory cap, which the Session's authority decides. */
  readonly maximumMemoryBytes: number;
  /** A Session's app-server, or a short-lived account probe. */
  readonly owner: CodexProcessOwner | CodexSessionOwner;
  readonly workingDirectory: string;
};

/** Session-lifetime bounds inside ADR-009's cooperative Codex tier. */
const codexSessionResourceLimits = {
  maximumCpuTimeMilliseconds: 12 * 60 * 60 * 1000,
  maximumProcessCount: 128,
  maximumWallTimeMilliseconds: 24 * 60 * 60 * 1000,
} as const;

const codexSessionLaunchRequest = (launch: CodexSessionLaunch) => ({
  arguments_: launch.arguments_,
  environment: launch.environment,
  executable: launch.executable,
  limits: {
    ...codexSessionResourceLimits,
    maximumMemoryBytes: launch.maximumMemoryBytes,
  },
  owner: launch.owner,
  standardInput: "pipe" as const,
  streamLimits: codexStreamLimits,
  workingDirectory: launch.workingDirectory,
});

/** Launches `codex app-server` for one Session through the authorized manager. */
export const acquireCodexSessionProcess = Effect.fn(
  "CodexTransport.acquireSession",
)(function* (
  manager: ProcessResourceManagerService,
  launch: CodexSessionLaunch,
): Effect.fn.Return<CodexOwnedProcess, NodeRuntimeError, Scope.Scope> {
  const process_ = yield* manager.spawn(codexSessionLaunchRequest(launch));
  if (process_.control !== "process") {
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "transport_failed",
        "The Codex process received an invalid Terminal control authority.",
      ),
    );
  }
  const transport = yield* makeCodexTransport(process_);
  const owned: CodexOwnedProcess = {
    handleCleanupFailure: makeCleanupFailureHandler({
      executable: launch.executable,
      prefixArguments: [],
      workingDirectory: launch.workingDirectory,
    }),
    process: process_,
    transport,
  };
  yield* Effect.addFinalizer(() => releaseOwned(owned).pipe(Effect.orDie));
  return owned;
});

const withOwnedProcess = <TValue>(
  input: {
    readonly command: CodexCommand;
    readonly manager: ProcessResourceManagerService;
    readonly owner: CodexProcessOwner;
  },
  use: (owned: CodexOwnedProcess) => Effect.Effect<TValue, CodexProbeFailure>,
): Effect.Effect<TValue, CodexProbeFailure | NodeRuntimeError> =>
  Effect.scoped(
    acquireCodexAppServerProcess(
      input.manager,
      input.command,
      input.owner,
    ).pipe(Effect.flatMap(use)),
  ).pipe(
    // A cleanup defect sits beside the probe's own failure, which Effect also
    // turns into a defect once a finalizer dies; typed handlers would surface
    // the probe failure. An unknown process-tree cleanup must surface instead.
    Effect.catchCause((cause) => {
      const cleanupDefects = cause.reasons.filter(
        (reason) =>
          Cause.isDieReason(reason) &&
          !(reason.defect instanceof CodexProbeFailure),
      );
      return Effect.failCause(
        cleanupDefects.length > 0 ? Cause.fromReasons(cleanupDefects) : cause,
      );
    }),
  );

type CodexProbeResponse =
  | { readonly kind: "accountRead" }
  | { readonly kind: "initialize"; readonly value: CodexHandshakeResult };

const decodeProtocolResponse = (value: {
  readonly id: unknown;
}): CodexProbeResponse | undefined => {
  if (value.id === 1) {
    requireCodexAccountReadResponse(value);
    return { kind: "accountRead" };
  }
  if (value.id !== 0) return;
  const result = parseCodexInitializeResponse(value);
  const executableVersion = parseCodexExecutableVersion(result);
  if (executableVersion === undefined) {
    throw new CodexProbeFailure("protocol_invalid");
  }
  return {
    kind: "initialize",
    value: { ...result, executableVersion },
  };
};

const parseProtocolValue = (value: unknown): CodexProbeResponse | undefined => {
  if (typeof value !== "object" || value === null || !("id" in value)) {
    return;
  }
  try {
    return decodeProtocolResponse(value);
  } catch (error) {
    if (error instanceof CodexProbeFailure) throw error;
    if (Schema.isSchemaError(error)) {
      throw new CodexProbeFailure("protocol_invalid");
    }
    throw error;
  }
};

class HandshakeObserver {
  #initialize: CodexHandshakeResult | undefined;

  constructor(
    private readonly observer: ProcessObserver<CodexHandshakeResult>,
    private readonly maiaVersion: string,
    private readonly transport: CodexJsonLineTransport,
  ) {}

  start(): void {
    this.transport.write(codexInitializeRequest(this.maiaVersion));
  }

  onRecord(value: unknown): CodexJsonRecordDisposition {
    const response = parseProtocolValue(value);
    if (response?.kind === "initialize") {
      if (this.#initialize !== undefined) {
        throw new CodexProbeFailure("protocol_invalid");
      }
      this.#initialize = response.value;
      codexPostInitializeRecords.forEach((record) => {
        this.transport.write(record);
      });
    } else if (response?.kind === "accountRead") {
      if (this.#initialize === undefined) {
        throw new CodexProbeFailure("protocol_invalid");
      }
      this.observer.finish(Effect.succeed(this.#initialize));
    }
    return "consume";
  }
}

export const cleanupCodexOwnedProcess = (
  owned: CodexOwnedProcess,
): Effect.Effect<void> => releaseOwned(owned).pipe(Effect.orDie);

const probeFailureReason = (
  reason: CodexTransportFailureReason,
): CodexProbeFailureReason => {
  if (reason === "executable_not_found") return "executable_not_found";
  if (reason === "protocol_invalid" || reason === "output_limit_exceeded") {
    return "protocol_invalid";
  }
  return "handshake_failed";
};

const registerHandshakeRoute = (
  owned: CodexOwnedProcess,
  observer: ProcessObserver<CodexHandshakeResult>,
  handshake: HandshakeObserver,
): CodexJsonRouteRegistration =>
  owned.transport.register({
    maximumBytes: codexProbePolicy.maximumOutputBytes,
    maximumChunks: codexProbePolicy.maximumOutputChunks,
    maximumRecords: codexProbePolicy.maximumOutputRecords,
    onFailure: (failure) => {
      observer.finish(
        failure.pipe(
          Effect.mapError(
            (transportFailure) =>
              new CodexProbeFailure(
                probeFailureReason(transportFailure.reason),
              ),
          ),
        ),
      );
    },
    onRecord: (value) => handshake.onRecord(value),
    outputFailureReason: "protocol_invalid",
  });

const observeHandshake = (owned: CodexOwnedProcess, maiaVersion: string) =>
  Effect.callback<CodexHandshakeResult, CodexProbeFailure>((resume) => {
    let releaseRoute = noOperation;
    const observer = new ProcessObserver(resume, () => {
      releaseRoute();
    });
    const handshake = new HandshakeObserver(
      observer,
      maiaVersion,
      owned.transport,
    );
    const registration = registerHandshakeRoute(owned, observer, handshake);
    releaseRoute = registration.release;
    if (observer.settled) releaseRoute();
    handshake.start();
    return Effect.sync(releaseRoute).pipe(
      Effect.andThen(cleanupCodexOwnedProcess(owned)),
    );
  });

export const runCodexHandshake = (
  manager: ProcessResourceManagerService,
  command: CodexCommand,
  input: {
    readonly maiaVersion: string;
    readonly owner: CodexProcessOwner;
  },
) =>
  withOwnedProcess({ command, manager, owner: input.owner }, (owned) =>
    observeHandshake(owned, input.maiaVersion).pipe(
      Effect.timeoutOrElse({
        duration: codexProbePolicy.handshakeDeadline,
        orElse: () => Effect.fail(new CodexProbeFailure("handshake_failed")),
      }),
    ),
  );
