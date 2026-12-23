import type {
  ProcessContainmentTier,
  ProcessResourceLimits,
  ProcessStreamLimits,
  ProcessTerminationReason,
} from "../../contract/index.js";

export const PROCESS_HOST_PROTOCOL_MAGIC = Buffer.from("MAIAPH03", "ascii");
export const PROCESS_HOST_PROTOCOL_VERSION = 3;
export const PROCESS_HOST_NONCE_BYTES = 32;
export const PROCESS_HOST_FRAME_HEADER_BYTES = 48;
export const PROCESS_HOST_MAX_PAYLOAD_BYTES = 256 * 1024;
export const PROCESS_HOST_MAX_CONTROL_MESSAGES = 4096;
export const PROCESS_HOST_MAX_DIAGNOSTIC_BYTES = 1024;
export const PROCESS_HOST_LEASE_TOKEN_BYTES = 32;
export const PROCESS_HOST_MAXIMUM_U16 = 65_535;
export const PROCESS_HOST_MAXIMUM_U32 = 4_294_967_295;
export const PROCESS_HOST_MAXIMUM_U64 = 18_446_744_073_709_551_615n;

export const processHostCapabilityBit = {
  hostCpuTimeMetric: 1n << 14n,
  hostFileDescriptorMetric: 1n << 19n,
  hostIoReadMetric: 1n << 20n,
  hostIoWriteMetric: 1n << 21n,
  hostMemoryMetric: 1n << 15n,
  hostObservedPeakRssMetric: 1n << 17n,
  hostProcessCountMetric: 1n << 18n,
  hostRssMetric: 1n << 16n,
  hostWallTimeMetric: 1n << 22n,
  survivorCleanup: 1n << 13n,
  targetCpuTimeLimit: 1n,
  targetCpuTimeMetric: 1n << 4n,
  targetFileDescriptorMetric: 1n << 9n,
  targetIoReadMetric: 1n << 10n,
  targetIoWriteMetric: 1n << 11n,
  targetMemoryLimit: 1n << 1n,
  targetMemoryMetric: 1n << 5n,
  targetObservedPeakRssMetric: 1n << 7n,
  targetProcessCountLimit: 1n << 2n,
  targetProcessCountMetric: 1n << 8n,
  targetRssMetric: 1n << 6n,
  targetWallTimeLimit: 1n << 3n,
  targetWallTimeMetric: 1n << 12n,
} as const;

export const PROCESS_HOST_KNOWN_CAPABILITY_BITMAP = (1n << 23n) - 1n;
export const PROCESS_HOST_REQUIRED_TARGET_LIMIT_BITMAP =
  processHostCapabilityBit.targetCpuTimeLimit |
  processHostCapabilityBit.targetMemoryLimit |
  processHostCapabilityBit.targetProcessCountLimit |
  processHostCapabilityBit.targetWallTimeLimit;

export const processHostMessageType = {
  attach: 11, // 0x000B
  attached: 32_778, // 0x800A
  attachedReplay: 32_779, // 0x800B
  attachReplay: 12, // 0x000C
  cleanup: 0x80_08,
  exit: 0x80_06,
  failed: 0x80_07,
  launch: 0x00_01,
  lease: 10, // 0x000A
  prepared: 0x80_01,
  snapshot: 0x80_05,
  start: 0x00_02,
  started: 0x80_02,
  stderrData: 0x80_04,
  stdinClose: 0x00_04,
  stdinData: 0x00_03,
  stdoutData: 0x80_03,
  terminalAcknowledged: 0x80_09,
  terminalClose: 0x00_06,
  terminalResize: 0x00_07,
  terminalSignal: 0x00_08,
  terminalWrite: 0x00_09,
  terminate: 0x00_05,
} as const;

export type ProcessHostMessageType =
  (typeof processHostMessageType)[keyof typeof processHostMessageType];

export type ProcessHostTargetTriple =
  "darwin-arm64" | "linux-arm64" | "linux-x64" | "win32-x64";

export type ProcessHostFrame = {
  readonly [TType in ProcessHostMessageType]: {
    readonly nonce: Uint8Array;
    readonly payload: Uint8Array;
    readonly type: TType;
  };
}[ProcessHostMessageType];

export type ProcessHostLaunchPayload = {
  readonly arguments_: readonly string[];
  readonly environment: Readonly<Record<string, string>>;
  readonly executable: string;
  readonly interactiveTerminal?: {
    readonly columns: number;
    readonly generation: number;
    readonly nativeOperationSequence: number;
    readonly rows: number;
    readonly terminalId: string;
  };
  readonly invocationAttachment?: "inherited-handle";
  readonly limits: ProcessResourceLimits;
  readonly selectedTier: ProcessContainmentTier;
  readonly standardInput: "ignore" | "pipe";
  readonly streamLimits: ProcessStreamLimits;
  readonly targetTriple: ProcessHostTargetTriple;
  readonly workingDirectory: string;
};

/** How long the helper keeps the tree after the Node connection drops, and
 * the secret that alone lets a Node attach again. */
export type ProcessHostLease = {
  readonly milliseconds: number;
  readonly token: Uint8Array;
};

export type ProcessHostTerminalIdentity = {
  readonly generation: number;
  readonly nativeOperationSequence: number;
  readonly terminalId: string;
};

export type ProcessHostTerminalSignal = "hangup" | "interrupt" | "terminate";

export type ProcessHostTerminalAcknowledgement = ProcessHostTerminalIdentity &
  (
    | {
        readonly acceptedBytes: number;
        readonly byteLength: number;
        readonly inputId: string;
        readonly inputSequence: number;
        readonly operation: "write";
        readonly sha256: string;
      }
    | {
        readonly cleanup: ProcessHostCleanupProof;
        readonly operation: "close";
      }
    | {
        readonly columns: number;
        readonly operation: "resize";
        readonly rows: number;
      }
    | {
        readonly operation: "signal";
        readonly signal: ProcessHostTerminalSignal;
      }
  );

export type ProcessHostResourceMetrics = {
  readonly cpuTimeMilliseconds: ProcessHostMetricValue;
  readonly fileDescriptorCount: ProcessHostMetricValue;
  readonly ioReadBytes: ProcessHostMetricValue;
  readonly ioWriteBytes: ProcessHostMetricValue;
  readonly memoryBytes: ProcessHostMetricValue;
  readonly observedPeakRssBytes: ProcessHostMetricValue;
  readonly processCount: ProcessHostMetricValue;
  readonly rssBytes: ProcessHostMetricValue;
  readonly wallTimeMilliseconds: ProcessHostMetricValue;
};

export type ProcessHostSnapshotPayload = {
  readonly capabilityBitmap: bigint;
  readonly host: ProcessHostResourceMetrics;
  readonly target: ProcessHostResourceMetrics;
};

export type ProcessHostMetricUnavailableReason =
  | "not_exposed"
  | "permission_denied"
  | "platform_unsupported"
  | "process_churn";

export type ProcessHostMetricValue =
  | {
      readonly reason: ProcessHostMetricUnavailableReason;
      readonly state: "unavailable";
    }
  | { readonly state: "available"; readonly value: bigint };

export type ProcessHostFailurePhase =
  "cleanup" | "launch" | "prepare" | "protocol" | "run";

export type ProcessHostFailureCode =
  | "internal"
  | "limit_unavailable"
  | "outcome_unknown"
  | "path_invalid"
  | "platform_unsupported"
  | "protocol_invalid"
  | "resource_exhausted";

export type ProcessHostCleanupProof =
  | "cleanup_unknown"
  | "cooperative_group_complete"
  | "cooperative_known_descendants_absent"
  | "linux_cgroup_empty"
  | "windows_job_empty";

export type ProcessHostMessage =
  | {
      /** Sent on the control socket, never on the launch connection. */
      readonly body: { readonly token: Uint8Array };
      readonly type: typeof processHostMessageType.attach;
    }
  | {
      /** The bytes of each stream the helper already wrote to earlier connections. */
      readonly body: {
        readonly stderrBytes: bigint;
        readonly stdoutBytes: bigint;
      };
      readonly type: typeof processHostMessageType.attached;
    }
  | {
      /** The reply to `attachReplay`: the offsets of `attached` and the replay tail. */
      readonly body: {
        /** The index of the first data frame that follows; both streams count together. */
        readonly firstFrameIndex: bigint;
        /** Whether the indexes are those every Node numbered the output with. */
        readonly stable: boolean;
        readonly stderrBytes: bigint;
        readonly stdoutBytes: bigint;
      };
      readonly type: typeof processHostMessageType.attachedReplay;
    }
  | {
      /** The request for the reply above; a helper that does not know it closes on it. */
      readonly body: { readonly token: Uint8Array };
      readonly type: typeof processHostMessageType.attachReplay;
    }
  | {
      readonly body: ProcessHostCleanupProof;
      readonly type: typeof processHostMessageType.cleanup;
    }
  | {
      readonly body: ProcessHostLaunchPayload;
      readonly type: typeof processHostMessageType.launch;
    }
  | {
      readonly body: ProcessHostLease;
      readonly type: typeof processHostMessageType.lease;
    }
  | {
      readonly body: ProcessHostSnapshotPayload;
      readonly type: typeof processHostMessageType.snapshot;
    }
  | {
      readonly body: ProcessHostTerminalAcknowledgement;
      readonly type: typeof processHostMessageType.terminalAcknowledged;
    }
  | {
      readonly body: ProcessHostTerminalIdentity & {
        readonly byteLength: number;
        readonly bytes: Uint8Array;
        readonly inputId: string;
        readonly inputSequence: number;
        readonly sha256: string;
      };
      readonly type: typeof processHostMessageType.terminalWrite;
    }
  | {
      readonly body: ProcessHostTerminalIdentity & {
        readonly columns: number;
        readonly rows: number;
      };
      readonly type: typeof processHostMessageType.terminalResize;
    }
  | {
      readonly body: ProcessHostTerminalIdentity & {
        readonly signal: ProcessHostTerminalSignal;
      };
      readonly type: typeof processHostMessageType.terminalSignal;
    }
  | {
      readonly body: ProcessHostTerminalIdentity;
      readonly type: typeof processHostMessageType.terminalClose;
    }
  | {
      readonly body: ProcessTerminationReason;
      readonly type: typeof processHostMessageType.terminate;
    }
  | {
      readonly body: Uint8Array;
      readonly type: typeof processHostMessageType.stderrData;
    }
  | {
      readonly body: Uint8Array;
      readonly type: typeof processHostMessageType.stdinData;
    }
  | {
      readonly body: Uint8Array;
      readonly type: typeof processHostMessageType.stdoutData;
    }
  | {
      readonly body: {
        readonly capabilityBitmap: bigint;
        readonly receipt: Uint8Array;
        readonly selectedTier: ProcessContainmentTier;
        readonly targetTriple: ProcessHostTargetTriple;
      };
      readonly type: typeof processHostMessageType.prepared;
    }
  | {
      readonly body: {
        readonly code: null | number;
        readonly signal: ProcessHostSignal;
      };
      readonly type: typeof processHostMessageType.exit;
    }
  | {
      readonly body: {
        readonly code: ProcessHostFailureCode;
        readonly diagnostic: string;
        readonly phase: ProcessHostFailurePhase;
      };
      readonly type: typeof processHostMessageType.failed;
    }
  | {
      readonly body: {
        readonly monotonicTimeNanoseconds: bigint;
        readonly terminal?: ProcessHostTerminalIdentity;
      };
      readonly type: typeof processHostMessageType.started;
    }
  | { readonly type: typeof processHostMessageType.start }
  | { readonly type: typeof processHostMessageType.stdinClose };

export type ProcessHostSignal =
  | "none"
  | "sigabrt"
  | "sighup"
  | "sigint"
  | "sigkill"
  | "sigquit"
  | "sigterm"
  | "unknown";

export type ProcessHostProtocolFailureReason =
  | "capability_invalid"
  | "frame_invalid"
  | "frame_limit"
  | "message_invalid"
  | "nonce_invalid"
  | "order_invalid"
  | "receipt_invalid"
  | "text_invalid";

export class ProcessHostProtocolError extends Error {
  constructor(readonly reason: ProcessHostProtocolFailureReason) {
    super("The Maia process-host protocol input is invalid.");
    this.name = "ProcessHostProtocolError";
  }
}
