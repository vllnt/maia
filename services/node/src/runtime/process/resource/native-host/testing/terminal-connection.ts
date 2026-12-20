import { Deferred, Effect, type FiberSet, Ref, Stream } from "effect";

import type { RegisteredProcessResourceLaunchRequest } from "../../contract/index.js";
import type { NativeProcessHostTransport } from "../bootstrap/index.js";
import { NativeProcessHostConnection } from "../connection/index.js";
import {
  PROCESS_HOST_NONCE_BYTES,
  type ProcessHostLease,
} from "../protocol/index.js";

import {
  type ConnectionParts,
  handshakeConnection,
  makeConnectionParts,
} from "./connection-handshake.js";

export const terminalId = "terminal_fence_interruption";

export const terminalRequest: RegisteredProcessResourceLaunchRequest = {
  arguments_: ["-l"],
  environment: { ["LANG"]: "C" },
  executable: "/bin/zsh",
  interactiveTerminal: {
    columns: 80,
    generation: 1,
    nativeOperationSequence: 1,
    rows: 24,
    terminalId,
  },
  limits: {
    maximumCpuTimeMilliseconds: 60_000,
    maximumMemoryBytes: 512 * 1024 * 1024,
    maximumProcessCount: 16,
    maximumWallTimeMilliseconds: 120_000,
  },
  owner: {
    kind: "interactive-terminal",
    terminalId,
    workspaceId: "workspace_terminal_fence",
  },
  selectedTier: "local_user_interactive_terminal",
  standardInput: "pipe",
  streamLimits: {
    maximumDataChunkBytes: 32 * 1024,
    maximumPendingInputBytes: 64 * 1024,
    maximumPendingOutputBytes: 256 * 1024,
  },
  workingDirectory: "/tmp",
};

type FixtureLease = {
  readonly keep: Effect.Effect<void>;
  readonly lease: ProcessHostLease;
};

const terminalStarted = {
  monotonicTimeNanoseconds: 1n,
  terminal: { generation: 1, nativeOperationSequence: 1, terminalId },
};

const makeTerminalProbe = Effect.fnUntraced(function* () {
  return {
    aborted: yield* Deferred.make<true>(),
    aborts: yield* Ref.make(0),
    closed: yield* Deferred.make<true>(),
    closes: yield* Ref.make(0),
    helperExit: yield* Deferred.make<{
      readonly code: null | number;
      readonly signal: null | string;
    }>(),
    helperGone: yield* Deferred.make<true>(),
    nextTerminalDispatched: yield* Deferred.make<true>(),
    nonce: Buffer.alloc(PROCESS_HOST_NONCE_BYTES, 90),
    terminalDispatched: yield* Deferred.make<true>(),
    transportEvents: yield* Ref.make<readonly ("abort" | "close")[]>([]),
    writes: yield* Ref.make<readonly Buffer[]>([]),
  };
});

type TerminalProbe = Effect.Success<ReturnType<typeof makeTerminalProbe>>;

type TransportStep = {
  readonly count: Ref.Ref<number>;
  readonly done: Deferred.Deferred<true>;
  readonly event: "abort" | "close";
  readonly events: Ref.Ref<readonly ("abort" | "close")[]>;
};

const transportStep = (step: TransportStep) =>
  Ref.update(step.count, (value) => value + 1).pipe(
    Effect.andThen(Ref.update(step.events, (all) => [...all, step.event])),
    Effect.andThen(Deferred.succeed(step.done, true)),
    Effect.asVoid,
  );

const terminalWrite = (probe: TerminalProbe) => (bytes: Uint8Array) =>
  Ref.modify(probe.writes, (frames) => {
    const next = [...frames, Buffer.from(bytes)];
    return [next.length, next] as const;
  }).pipe(
    Effect.flatMap((count) => {
      if (count === 3) return Deferred.succeed(probe.terminalDispatched, true);
      if (count === 4) {
        return Deferred.succeed(probe.nextTerminalDispatched, true);
      }
      return Effect.succeed(false);
    }),
    Effect.asVoid,
  );

const terminalTransport = (
  probe: TerminalProbe,
  leased: FixtureLease | undefined,
): NativeProcessHostTransport => ({
  abortHelper: transportStep({
    count: probe.aborts,
    done: probe.aborted,
    event: "abort",
    events: probe.transportEvents,
  }),
  closeInput: transportStep({
    count: probe.closes,
    done: probe.closed,
    event: "close",
    events: probe.transportEvents,
  }),
  exit: Deferred.await(probe.helperExit),
  ...(leased === undefined ? {} : { keep: leased.keep }),
  read: Stream.fromEffectDrain(Deferred.await(probe.helperGone)),
  write: terminalWrite(probe),
});

const connectTerminal = Effect.fnUntraced(function* (
  probe: TerminalProbe,
  parts: ConnectionParts,
  leased: FixtureLease | undefined,
) {
  const connection = yield* NativeProcessHostConnection.make({
    ...parts,
    nonce: probe.nonce,
    releaseAdmission: Effect.void,
    request: terminalRequest,
    serializedInbound: false,
    transport: terminalTransport(probe, leased),
  });
  yield* handshakeConnection({
    connection,
    lease: leased?.lease,
    nonce: probe.nonce,
    request: terminalRequest,
    started: terminalStarted,
    writes: probe.writes,
  });
  return connection;
});

export const makeStartedTerminalConnection = Effect.fnUntraced(function* (
  fibers?: FiberSet.FiberSet,
  leased?: FixtureLease,
) {
  const probe = yield* makeTerminalProbe();
  const parts = yield* makeConnectionParts(
    terminalRequest.streamLimits,
    fibers,
  );
  const connection = yield* connectTerminal(probe, parts, leased);
  const control = connection.terminalControl;
  if (control === undefined) return yield* Effect.die("missing control");
  const { inputAdmission, terminalAdmission } = parts;
  return { ...probe, connection, control, inputAdmission, terminalAdmission };
});

export const resize = (
  control: NonNullable<NativeProcessHostConnection["terminalControl"]>,
  nativeOperationSequence = 2,
) =>
  control.resize({
    columns: 100,
    generation: 1,
    nativeOperationSequence,
    rows: 40,
    terminalId,
  });

export const write = (
  control: NonNullable<NativeProcessHostConnection["terminalControl"]>,
  nativeOperationSequence = 2,
) => {
  const bytes = Buffer.of(0x61);
  return control.write({
    bytes,
    generation: 1,
    inputId: `input_${String(nativeOperationSequence)}`,
    inputSequence: nativeOperationSequence - 1,
    nativeOperationSequence,
    sha256: "ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb",
    terminalId,
  });
};
