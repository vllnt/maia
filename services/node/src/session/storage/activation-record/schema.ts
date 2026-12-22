import {
  EXECUTOR_IDS,
  type McpServerSpec,
  SESSION_EFFORT_LEVELS,
} from "@maiaos/protocol";
import { Schema } from "effect";

import type { SessionEffort } from "../executor/index.js";
import type { SessionToolSelection } from "../tool-selection/index.js";

export type SessionActivationFailureReason =
  "activation_failed" | "activation_outcome_unknown" | "runtime_exited";

export type SessionActivationStatus =
  "failed" | "launching" | "queued" | "ready" | "recovering" | "stopped";

export type SessionPiProviderSelection = {
  readonly model: string;
  readonly poolId: string;
  readonly providerId: string;
};

/** What a host-authority Session fixed at creation: the vendor permission mode, when the caller passed one. */
export type SessionHostAuthority = { readonly permission?: string };

export type SessionRuntimeActivation = {
  /** `write` for a coding Session whose own worktree is still active. */
  readonly access: "read" | "write";
  readonly commandId: string;
  readonly createdAt: string;
  /**
   * No turn has reached the runtime, so it holds no conversation to reopen:
   * a resume opens a new one in its place.
   */
  readonly empty?: true;
  readonly executableVersion?: string;
  /** Present for vendor executor Sessions (runtime 'codex'). */
  readonly executor?: {
    readonly connectionId: string;
    /** The effort the Session fixed at creation; absent for the vendor default. */
    readonly effort?: SessionEffort;
    /** The instruction of the Agent revision the Session started from. */
    readonly instruction?: string;
    readonly kind: string;
    /** The selected MCP servers still active in the Node's registry, read at each launch. */
    readonly mcpServers?: readonly McpServerSpec[];
    /** The model a gateway Session fixed at creation. */
    readonly model?: string;
  };
  readonly failureReason?: SessionActivationFailureReason;
  /** Present for a host-authority Session (D-198): no Maia sandbox. */
  readonly hostAuthority?: SessionHostAuthority;
  readonly profile: "codex" | "pi-rpc";
  readonly provider?: SessionPiProviderSelection;
  readonly repositoryIdentity: {
    readonly gitCommonDevice: bigint;
    readonly gitCommonDirectory: string;
    readonly gitCommonInode: bigint;
    readonly rootDevice: bigint;
    readonly rootInode: bigint;
  };
  readonly runtime: "codex" | typeof EXECUTOR_IDS.pi;
  readonly runtimeSessionId?: string;
  readonly runtimeThreadId?: string;
  readonly sessionId: string;
  /** Where the Session starts inside `workingDirectory`, as it asked; absent for the root. */
  readonly startDirectory?: string;
  readonly status: SessionActivationStatus;
  /**
   * The Session's stop revision at the read of this activation. A later stop
   * moves the revision and makes the writes of this attempt stale.
   */
  readonly stopRevision?: string;
  /** The tool selection acquired with this launch's executor configuration. */
  readonly toolSelection?: SessionToolSelection;
  readonly toolSelectionRevision?: string;
  readonly updatedAt: string;
  readonly workingDirectory: string;
  readonly workspaceId: string;
};

const activationRowSchema = Schema.Struct({
  coding: Schema.Literals([0, 1]),
  commandId: Schema.String,
  createdAt: Schema.String,
  empty: Schema.Literals([0, 1]),
  executableVersion: Schema.NullOr(Schema.String),
  executorConnectionId: Schema.NullOr(Schema.String),
  executorEffort: Schema.NullOr(
    Schema.Literals(SESSION_EFFORT_LEVELS[EXECUTOR_IDS.codex]),
  ),
  executorKind: Schema.NullOr(Schema.String),
  executorModel: Schema.NullOr(Schema.String),
  failureReason: Schema.NullOr(
    Schema.Literals([
      "activation_failed",
      "activation_outcome_unknown",
      "runtime_exited",
    ]),
  ),
  gitCommonDevice: Schema.BigIntFromString,
  gitCommonDirectory: Schema.String,
  gitCommonInode: Schema.BigIntFromString,
  hostAuthority: Schema.Literals([0, 1]),
  model: Schema.NullOr(Schema.String),
  permission: Schema.NullOr(Schema.String),
  profile: Schema.Literals(["codex", "pi-rpc"]),
  providerId: Schema.NullOr(Schema.String),
  providerPoolId: Schema.NullOr(Schema.String),
  rootDevice: Schema.BigIntFromString,
  rootInode: Schema.BigIntFromString,
  runtime: Schema.Literals(["codex", EXECUTOR_IDS.pi]),
  runtimeSessionId: Schema.NullOr(Schema.String),
  runtimeThreadId: Schema.NullOr(Schema.String),
  sessionId: Schema.String,
  startDirectory: Schema.NullOr(Schema.String),
  status: Schema.Literals([
    "failed",
    "launching",
    "queued",
    "ready",
    "recovering",
    "stopped",
  ]),
  stopRevision: Schema.String,
  updatedAt: Schema.String,
  workingDirectory: Schema.String,
  workspaceId: Schema.String,
}).check(
  Schema.makeFilter(
    (value) => {
      const providerMissing =
        value.providerPoolId === null &&
        value.providerId === null &&
        value.model === null;
      const providerComplete =
        value.providerPoolId !== null &&
        value.providerId !== null &&
        value.model !== null;
      return (
        (value.runtime === "codex" &&
          value.profile === "codex" &&
          providerMissing) ||
        (value.runtime === EXECUTOR_IDS.pi &&
          value.profile === "pi-rpc" &&
          (providerComplete ||
            ((value.status === "failed" || value.status === "stopped") &&
              providerMissing)))
      );
    },
    { expected: "a correlated session runtime and profile" },
  ),
);

export const decodeActivationRow =
  Schema.decodeUnknownSync(activationRowSchema);

const instructionRowSchema = Schema.Struct({ instruction: Schema.String });

export const decodeInstructionRow =
  Schema.decodeUnknownSync(instructionRowSchema);
