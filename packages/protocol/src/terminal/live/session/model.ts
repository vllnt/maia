export type LiveTerminalViewport = {
  readonly columns: number;
  readonly rows: number;
};

export type LiveTerminalExecutionCapability = {
  readonly assumption: "cooperative_unsandboxed_local_user_code_may_include_automation";
  readonly hardContainment: false;
  readonly limits: {
    readonly cpuTime: "unavailable";
    readonly memory: "unavailable";
    readonly processCount: "unavailable";
    readonly survivorCleanup: "unavailable";
    readonly wallTime: "cooperative";
  };
  readonly measurementSources: {
    readonly host: "process_host";
    readonly knownMembers: "darwin_descendant_snapshot" | "linux_cgroup";
  };
  readonly releaseQualified: false;
  readonly revocationPolicyRevision: "adr-009-local-user-interactive-terminal/v1";
  readonly sourceCandidate: true;
  readonly tier: "local_user_interactive_terminal";
};

/**
 * Why the process host failed a Terminal, when it said: the step that failed
 * (`launch` before the shell ran, `run` after) and the host's words, capped
 * and with secrets redacted.
 */
export type LiveTerminalFailure = {
  readonly message: string;
  readonly step: "cleanup" | "launch" | "prepare" | "protocol" | "run";
};

export type LiveTerminalCleanup =
  | {
      readonly failure?: LiveTerminalFailure;
      readonly reason:
        | "cleanup_deadline"
        | "containment_lost"
        | "host_failed"
        | "identity_observation_lost"
        | "native_acknowledgement_lost"
        | "node_restarted";
      readonly semantic: "known_identity_members";
      readonly state: "unknown";
    }
  | {
      readonly semantic: "known_identity_members";
      readonly state: "pending";
    }
  | {
      readonly semantic: "known_identity_members_complete";
      readonly state: "known_identity_members_complete";
      readonly unknownSurvivorExclusion: "unavailable";
    };

export type LiveTerminalExit = {
  readonly code?: number;
  readonly observedAt: string;
  readonly signal?: "hangup" | "interrupt" | "kill" | "terminate" | "unknown";
};

export type LiveTerminalState =
  "closing" | "creating" | "disconnected" | "exited" | "restarting" | "running";

type LiveTerminalSessionBase = {
  readonly capability: LiveTerminalExecutionCapability;
  readonly chunkHead: string;
  readonly createdAt: string;
  readonly eventHead: string;
  readonly generation: number;
  readonly id: string;
  readonly mutationHead: string;
  readonly projectId: string;
  readonly revision: string;
  readonly schemaVersion: "maia.terminal-session/v1alpha1";
  readonly updatedAt: string;
  readonly viewport: LiveTerminalViewport;
  readonly workspaceId: string;
  readonly workspaceRevision: string;
};

export type LiveTerminalSession = LiveTerminalSessionBase &
  (
    | {
        readonly cleanup: Extract<
          LiveTerminalCleanup,
          { state: "known_identity_members_complete" | "pending" }
        >;
        readonly state: "restarting";
      }
    | {
        readonly cleanup: Extract<LiveTerminalCleanup, { state: "pending" }>;
        readonly state: "closing";
      }
    | {
        readonly cleanup: Extract<LiveTerminalCleanup, { state: "pending" }>;
        readonly state: "creating" | "running";
      }
    | {
        readonly cleanup: Extract<LiveTerminalCleanup, { state: "unknown" }>;
        readonly exit?: LiveTerminalExit;
        readonly state: "disconnected";
      }
    | {
        readonly cleanup: LiveTerminalCleanup;
        readonly exit: LiveTerminalExit;
        readonly state: "exited";
      }
  );

export type LiveTerminalOutputChunk = {
  readonly bytesBase64: string;
  readonly capability: LiveTerminalExecutionCapability;
  readonly cursor: string;
  readonly generation: number;
  readonly recordedAt: string;
  readonly schemaVersion: "maia.terminal-observer-event/v1alpha1";
  readonly terminalId: string;
};
