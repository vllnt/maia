import type { EXECUTOR_IDS } from "@maiaos/protocol";
import type { Effect } from "effect";

import type { NodeRuntimeError } from "../../../../errors/index.js";
import type {
  ResolvedManagedPiWorkerArtifact,
  ResolvedSkillsPackage,
} from "../../launch/artifacts/index.js";

import type {
  ProcessContainmentTier,
  ProcessOwnerKind,
  ProcessResourceOwner,
} from "./snapshot.js";

export type ProcessResourceLimits = {
  readonly maximumCpuTimeMilliseconds: number;
  readonly maximumMemoryBytes: number;
  readonly maximumProcessCount: number;
  readonly maximumWallTimeMilliseconds: number;
};

export type ProcessStreamLimits = {
  readonly maximumDataChunkBytes: number;
  readonly maximumPendingInputBytes: number;
  readonly maximumPendingOutputBytes: number;
};

export type ProcessVouchTargetExpectation = {
  readonly adapter:
    | "codex"
    | "git"
    | "terminal"
    | typeof EXECUTOR_IDS.antigravity
    | typeof EXECUTOR_IDS.claudeCode
    | typeof EXECUTOR_IDS.grokCli
    | typeof EXECUTOR_IDS.maiaAgent
    | typeof EXECUTOR_IDS.pi;
  readonly adapterVersion: string;
  readonly executablePath: string;
  readonly ownerKinds: readonly ProcessOwnerKind[];
  readonly sandboxPolicyRevision: string;
  readonly sha256: string;
  readonly vouchPolicyRevision: string;
};

/**
 * Where a process host keeps one tree, recorded with its launch permit before
 * START, so a Node that restarts after a crash can check that the tree ended.
 *
 * - `darwin_process_group`: the macOS host leads its own process group and
 *   spawns its target into it. The group exists while any member lives, and
 *   the kernel never hands a live group's ID to a new process, so an empty
 *   group shows the host and every member that stayed in it ended. A host
 *   whose Node died stays in the group until no member it tracked lives, so
 *   an empty group also means the host saw no tracked survivor; a
 *   descendant it never tracked and that left the group is not covered.
 * - `linux_cgroup_parent`: the Linux host creates each tree's cgroup
 *   (`maia-tree-*`) beside its own; a cgroup reports `populated 0` once no
 *   process in it or below it lives, whatever process group it joined.
 * - `linux_process_group`: the cooperative Linux manager starts its target
 *   as the leader of a new process group and records the leader's start
 *   (clock ticks since boot) and the boot it ran in. An empty group, another
 *   boot, or a different process under the leader's ID shows the tree ended:
 *   the kernel never hands a live group's ID to a new process. As with the
 *   macOS group, a descendant that left the group is not covered.
 */
export type ProcessTreeContainment =
  | {
      /**
       * The Windows host's job object kills every process in it when its last
       * handle closes; the host verifies kill-on-close and no breakaway.
       */
      readonly kind: "windows_job";
    }
  | {
      /** `/proc/sys/kernel/random/boot_id` when the leader started. */
      readonly bootId: string;
      readonly kind: "linux_process_group";
      /** The leader's process ID, which is the group's ID. */
      readonly processGroupId: number;
      /** Field 22 of the leader's `/proc/PID/stat`. */
      readonly startTicks: number;
    }
  | {
      readonly kind: "darwin_process_group";
      readonly processGroupId: number;
    }
  | {
      readonly kind: "linux_cgroup_parent";
      /** The parent's path inside cgroupfs, as /proc/PID/cgroup reports it. */
      readonly path: string;
    };

/** Launch authority for one vouched vendor CLI binary (Codex, Claude Code). */
export type VendorLaunchAuthorization = {
  readonly authorizationRevision: string;
  readonly fenceId: string;
  readonly onLaunchFailed: (
    reason: "cleanup_unknown" | "failed",
  ) => Effect.Effect<void, NodeRuntimeError>;
  /** Records `started`, with where the host keeps the tree when it says. */
  readonly onPreparedToStart: (
    processTreeId: string,
    containment?: ProcessTreeContainment,
  ) => Effect.Effect<void, NodeRuntimeError>;
  readonly onTreeSettled: (
    reason: "cleanup_unknown" | "completed" | "failed" | "revoked_after_start",
  ) => Effect.Effect<void, NodeRuntimeError>;
  readonly permitId: string;
  readonly policy: {
    readonly adapterVersion: string;
    readonly sandboxPolicyRevision: string;
    readonly vouchPolicyRevision: string;
  };
  readonly vouchTarget: ProcessVouchTargetExpectation;
};

export type CodexLaunchAuthorization = VendorLaunchAuthorization;

export type PiRpcLaunchArtifactIdentity = {
  readonly entryPath: string;
  readonly entrySha256: string;
  readonly interpreterPath: string;
  readonly interpreterSha256: string;
  readonly interpreterVersion: string;
  readonly packageClosureSha256: string;
  readonly packageName: string;
  readonly packageVersion: string;
};

export type PiRpcNativeSessionIdentity = {
  readonly activation:
    | { readonly kind: "fresh"; readonly sessionFile?: string }
    | { readonly kind: "resume"; readonly sessionFile: string };
  readonly directory: string;
  readonly id: string;
};

export type PiRpcLaunchAuthorization = {
  readonly artifact: PiRpcLaunchArtifactIdentity;
  readonly authorizationRevision: string;
  readonly fenceId: string;
  /** Exact manager-normalized request bound by the single-dispatch permit. */
  readonly launchRequest: ProcessResourceLaunchRequest & {
    readonly owner: ProcessResourceOwner & {
      readonly commandId: string;
      readonly kind: "pi-rpc-probe" | "pi-rpc-session";
      readonly sessionId: string;
    };
  };
  readonly nativeSession: PiRpcNativeSessionIdentity;
  readonly onLaunchFailed: (
    reason: "cleanup_unknown" | "failed",
  ) => Effect.Effect<void, NodeRuntimeError>;
  /** Durable authorization and the full composite identity revalidate here. */
  readonly onPreparedToStart: (
    processTreeId: string,
  ) => Effect.Effect<void, NodeRuntimeError>;
  readonly onTreeSettled: (
    reason: "cleanup_unknown" | "completed" | "failed" | "revoked_after_start",
  ) => Effect.Effect<void, NodeRuntimeError>;
  readonly permitId: string;
  readonly policy: {
    readonly adapterVersion: string;
    readonly conversationPolicyRevision: string;
    readonly vouchPolicyRevision: string;
  };
};

export type ManagedPiLaunchAuthorization = {
  readonly artifact: ResolvedManagedPiWorkerArtifact;
  readonly launchRequest: ProcessResourceLaunchRequest & {
    readonly owner: ProcessResourceOwner & {
      readonly commandId: string;
      readonly kind: "pi-managed-session";
      readonly sessionId: string;
      readonly workspaceId: string;
    };
  };
};

/** The one listing of the bundled Skills CLI, bound to the package it may run. */
export type SkillsLaunchAuthorization = {
  readonly artifact: ResolvedSkillsPackage;
  readonly launchRequest: ProcessResourceLaunchRequest & {
    readonly owner: ProcessResourceOwner & {
      readonly commandId: string;
      readonly kind: "skills-listing";
    };
  };
};

export type InvocationAttachmentLaunchAuthorization = {
  readonly attachmentId: string;
  readonly parentProcessOwnerId?: string;
  readonly processOwnerId: string;
  readonly slotId: string;
};

export type ProcessLaunchAuthorization = {
  readonly antigravity?: VendorLaunchAuthorization;
  readonly claudeCode?: VendorLaunchAuthorization;
  readonly codex?: CodexLaunchAuthorization;
  readonly grokCli?: VendorLaunchAuthorization;
  readonly invocationAttachment?: InvocationAttachmentLaunchAuthorization;
  readonly maiaAgent?: VendorLaunchAuthorization;
  readonly managedPi?: ManagedPiLaunchAuthorization;
  readonly pi?: VendorLaunchAuthorization;
  readonly piRpc?: PiRpcLaunchAuthorization;
  readonly skills?: SkillsLaunchAuthorization;
};

export type ProcessResourceLaunchRequest = {
  readonly arguments_: readonly string[];
  /**
   * The macOS Seatbelt profile an ACP tree runs under, with the paths it
   * names as parameters, never as profile text. The macOS helper applies it
   * to itself before it spawns the tree, or fails the launch.
   */
  readonly darwinSeatbelt?: {
    readonly parameters: Readonly<Record<string, string>>;
    readonly profile: string;
  };
  readonly environment: Readonly<NodeJS.ProcessEnv>;
  readonly executable: string;
  /**
   * A coding Claude Code tree runs Claude's own filesystem sandbox, and a
   * Project command run by bubblewrap runs bubblewrap's; Landlock filesystem
   * rules would break both. The Linux helper honors it for the approved
   * Claude binary and the vouched bubblewrap alone. Codex trees always run
   * theirs.
   */
  readonly filesystem?: "vendor-sandbox";
  readonly interactiveTerminal?: {
    readonly columns: number;
    readonly generation: number;
    readonly nativeOperationSequence: number;
    readonly rows: number;
    readonly terminalId: string;
  };
  readonly limits: ProcessResourceLimits;
  readonly owner: ProcessResourceOwner;
  /**
   * Absolute paths a reading Claude Code worker tree must not read (the
   * profile runtime directory and the Maia auth file). The Linux helper
   * denies them with Landlock; on macOS an ACP tree's Seatbelt profile
   * carries them, and other trees have no such denial. Codex trees
   * and coding Claude Code trees carry them in their vendor's own settings
   * instead.
   */
  readonly readDenials?: readonly string[];
  readonly repositoryAuthority?: {
    readonly gitCommonDevice: string;
    readonly gitCommonDirectory: string;
    readonly gitCommonInode: string;
    readonly rootDevice: string;
    readonly rootInode: string;
    readonly rootPath: string;
  };
  readonly standardInput: "ignore" | "pipe";
  readonly streamLimits: ProcessStreamLimits;
  readonly workingDirectory: string;
};

/**
 * Manager-selected launch state. This type is not accepted by the manager's
 * caller-facing spawn operation; trusted manager policy constructs it.
 */
export type RegisteredProcessResourceLaunchRequest =
  ProcessResourceLaunchRequest & {
    readonly selectedTier: ProcessContainmentTier;
  };
