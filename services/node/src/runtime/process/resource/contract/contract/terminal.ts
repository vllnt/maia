import type { Effect, Stream } from "effect";

import type { NodeRuntimeError } from "../../../../errors/index.js";

import type {
  ManagedProcessExit,
  ManagedProcessSamplingDiagnostics,
  ManagedProcessSnapshot,
  ProcessCleanupOutcome,
  ProcessContainmentTier,
  ProcessResourceCapability,
} from "./snapshot.js";

export type ManagedProcessInput = {
  readonly close: Effect.Effect<void, NodeRuntimeError>;
  /** Takes bytes of any length; another write never lands between them. */
  readonly write: (bytes: Uint8Array) => Effect.Effect<void, NodeRuntimeError>;
};

export type ManagedTerminalIdentity = {
  readonly generation: number;
  readonly nativeOperationSequence: number;
  readonly terminalId: string;
};

export type ManagedTerminalCloseAcknowledgement = ManagedTerminalIdentity & {
  readonly cleanup: ProcessCleanupOutcome;
  readonly operation: "close";
};

export type ManagedTerminalResizeAcknowledgement = ManagedTerminalIdentity & {
  readonly columns: number;
  readonly operation: "resize";
  readonly rows: number;
};

export type ManagedTerminalSignalAcknowledgement = ManagedTerminalIdentity & {
  readonly operation: "signal";
  readonly signal: "hangup" | "interrupt" | "terminate";
};

export type ManagedTerminalWriteAcknowledgement = ManagedTerminalIdentity & {
  readonly acceptedBytes: number;
  readonly byteLength: number;
  readonly inputId: string;
  readonly inputSequence: number;
  readonly operation: "write";
  readonly sha256: string;
};

export type ManagedTerminalControl = {
  readonly close: (
    identity: ManagedTerminalIdentity,
  ) => Effect.Effect<ManagedTerminalCloseAcknowledgement, NodeRuntimeError>;
  readonly resize: (
    input: ManagedTerminalIdentity & {
      readonly columns: number;
      readonly rows: number;
    },
  ) => Effect.Effect<ManagedTerminalResizeAcknowledgement, NodeRuntimeError>;
  readonly signal: (
    input: ManagedTerminalIdentity & {
      readonly signal: "hangup" | "interrupt" | "terminate";
    },
  ) => Effect.Effect<ManagedTerminalSignalAcknowledgement, NodeRuntimeError>;
  readonly write: (
    input: ManagedTerminalIdentity & {
      readonly bytes: Uint8Array;
      readonly inputId: string;
      readonly inputSequence: number;
      readonly sha256: string;
    },
  ) => Effect.Effect<ManagedTerminalWriteAcknowledgement, NodeRuntimeError>;
};

type ManagedProcessBase = {
  readonly capability: ProcessResourceCapability;
  readonly exit: Effect.Effect<ManagedProcessExit, NodeRuntimeError>;
  readonly latestSnapshot: Effect.Effect<ManagedProcessSnapshot>;
  readonly recentSnapshots: Effect.Effect<readonly ManagedProcessSnapshot[]>;
  readonly samplingDiagnostics: Effect.Effect<ManagedProcessSamplingDiagnostics>;
  readonly standardError: Stream.Stream<Uint8Array, NodeRuntimeError>;
  readonly standardOutput: Stream.Stream<Uint8Array, NodeRuntimeError>;
  readonly treeId: string;
};

export type ManagedOrdinaryProcess = ManagedProcessBase & {
  readonly control: "process";
  readonly standardInput?: ManagedProcessInput;
  readonly terminalControl?: never;
  readonly terminate: Effect.Effect<ProcessCleanupOutcome, NodeRuntimeError>;
};

/**
 * What a Node that starts later needs, with the launch request, to take back
 * the Terminal of a helper that kept its tree under a lease. `token` is a
 * secret: store it owner-private and never in a log, receipt or event.
 */
export type ManagedTerminalAdoption = {
  readonly capabilityBitmap: bigint;
  readonly nonce: Uint8Array;
  readonly selectedTier: ProcessContainmentTier;
  readonly targetTriple: string;
  readonly token: Uint8Array;
};

/**
 * The lease of a Terminal. `keep` lets the helper keep the tree when the scope
 * that holds the Terminal ends; without it, that scope ends the tree.
 */
export type ManagedTerminalLease = {
  readonly adoption: ManagedTerminalAdoption;
  readonly keep: Effect.Effect<void>;
};

export type ManagedInteractiveTerminalProcess = ManagedProcessBase & {
  /** The helper's cleanup proof, which follows the exit once the tree empties. */
  readonly cleanup: Effect.Effect<ProcessCleanupOutcome, NodeRuntimeError>;
  readonly control: "interactive-terminal";
  /** Present when the helper keeps the tree under a lease when its Node goes away. */
  readonly lease?: ManagedTerminalLease;
  readonly standardInput?: never;
  readonly terminalControl: ManagedTerminalControl;
  readonly terminate?: never;
};

/**
 * A Terminal taken back from a helper that kept its tree. `earlierOutputBytes`
 * counts the output bytes, of both streams, the helper had sent to earlier Node
 * connections when this Node attached. Whoever numbers the output starts above
 * that count: each number an earlier Node issued took at least one of the bytes.
 * When the helper replays a tail of that output, `firstFrameIndex` names its
 * first frame: the launching Node numbered each output chunk by its frame, so
 * the replayed chunks take the numbers it issued, from this one.
 */
export type ManagedAdoptedTerminalProcess =
  ManagedInteractiveTerminalProcess & {
    readonly earlierOutputBytes: bigint;
    readonly firstFrameIndex?: bigint;
  };

export type ManagedProcess =
  ManagedInteractiveTerminalProcess | ManagedOrdinaryProcess;
