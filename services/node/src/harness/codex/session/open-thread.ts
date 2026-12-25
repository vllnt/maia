import type { Connection } from "@maiaos/protocol";
import { Effect, type FileSystem, Ref, type Scope } from "effect";

import type { NodeRuntimeError } from "../../../runtime/errors/index.js";
import type { ProcessResourceManagerService } from "../../../runtime/process/resource/contract/index.js";
import { confirmLaunchDirectory } from "../../../runtime/start-directory/index.js";
import type { SecretStoreService } from "../../../secret-store/index.js";
import type { SessionItemSink } from "../../../session/stream/index.js";
import type {
  ActivationPreparation,
  BackgroundJobSink,
  ConversationWakeSink,
  ExecutorSessionActivationInput,
  TurnSignalSink,
  WorkerApprovals,
} from "../../conversation/index.js";
import type { GatewayProxy } from "../../gateway/index.js";
import type { ExecutorHost } from "../../sandbox-host/index.js";
import type { CheckedFolder } from "../../worker-folders/index.js";
import type { WorkerCli, WorkerMcpCredential } from "../../worker-mcp/index.js";
import {
  type CodexSessionChannel,
  codexThreadHistoryBudget,
} from "../session-channel/index.js";
import {
  codexHostApprovalPolicy,
  codexLaunchDirectory,
} from "../session-launch/index.js";
import {
  codexHostThreadId,
  codexThreadId,
  codexThreadSettings,
} from "../session-protocol/index.js";

export type CodexExecutorDependencies = {
  /**
   * Where a coding worker's approval requests and questions wait for a
   * person; without it, Maia declines every request.
   */
  readonly approvals?: WorkerApprovals;
  readonly environment: Readonly<NodeJS.ProcessEnv>;
  /**
   * What a Linux host gives the vendor's own sandbox; Session creation
   * refuses up front when it lacks a prerequisite. Absent elsewhere.
   */
  readonly executorHost?: Effect.Effect<ExecutorHost | undefined>;
  /** Creates and removes a coding Session's cache folder. */
  readonly fileSystem: FileSystem.FileSystem;
  /** Starts a gateway Session's model proxy; a gateway Session fails closed without it. */
  readonly gatewayProxy?: GatewayProxy;
  /** Ports the Session leases at launch; it never fails a launch. */
  readonly leasedPorts?: (
    sessionId: string,
  ) => Effect.Effect<readonly number[]>;
  readonly maiaVersion: string;
  readonly manager: ProcessResourceManagerService;
  /** The Node's platform; `process.platform` when omitted. */
  readonly platform?: NodeJS.Platform;
  readonly readConnection: (
    connectionId: string,
  ) => Effect.Effect<Connection, NodeRuntimeError>;
  /**
   * Paths no Session may read: the runtime directory and auth file. Codex's
   * own sandbox denies them through the Session's permission profile.
   */
  readonly readDenials?: readonly string[];
  readonly recordLimit: (input: {
    readonly connectionId: string;
    readonly limitedUntil: string;
  }) => Effect.Effect<void, NodeRuntimeError>;
  readonly resolveExecutable: () => Effect.Effect<
    {
      readonly executable: string;
      readonly prefixArguments: readonly string[];
    },
    NodeRuntimeError
  >;
  /** Where a launch finds a gateway Connection's key; a gateway Session fails closed without it. */
  readonly secrets?: SecretStoreService;
  /**
   * The Session-bound credential a launch mints, as the file its worker MCP
   * server reads and the Node's origin; a failure fails the launch, so no
   * Session starts without its own.
   */
  readonly sessionCredential?: (
    sessionId: string,
  ) => Effect.Effect<WorkerMcpCredential, NodeRuntimeError, Scope.Scope>;
  /** This Node's own runtime and CLI bundle, which its worker MCP server runs. */
  readonly workerCli?: WorkerCli;
};

export type OpenInput = {
  readonly activation: ExecutorSessionActivationInput;
  /** Where the conversation reports the commands Codex runs past their turn. */
  readonly background?: BackgroundJobSink;
  readonly dependencies: CodexExecutorDependencies;
  readonly items?: SessionItemSink;
  /** What the activation's preparation gave this launch. */
  readonly preparation?: ActivationPreparation;
  /** Where the conversation reports what Codex says about the running turn. */
  readonly signals?: TurnSignalSink;
  /** Where the conversation reports a background command that ended after its turn. */
  readonly wakes?: ConversationWakeSink;
  /**
   * A sandboxed worker's folders where the Node checked them, and the
   * spellings the activation gave them; the activation then names the
   * checked ones.
   */
  readonly workerFolders?: {
    readonly checked: readonly CheckedFolder[];
    readonly named: readonly string[];
  };
};

/**
 * A host-authority thread names its sandbox and approval policy on every
 * start and resume, so no persisted thread setting or user configuration
 * decides them; Codex's response must match them.
 */
const hostPosture = (activation: ExecutorSessionActivationInput) =>
  activation.hostAuthority === undefined
    ? {}
    : {
        approvalPolicy: codexHostApprovalPolicy(activation),
        sandbox: "danger-full-access",
      };

const threadIdFrom = (activation: ExecutorSessionActivationInput) => {
  const policy = codexHostApprovalPolicy(activation);
  return (result: unknown) =>
    activation.hostAuthority === undefined
      ? codexThreadId(result)
      : codexHostThreadId(result, policy ?? "");
};

const threadRequest = (activation: ExecutorSessionActivationInput) => {
  const parameters = {
    cwd: codexLaunchDirectory(activation),
    ...hostPosture(activation),
  };
  const { request } = activation;
  return request.kind === "start" || request.empty === true
    ? { method: "thread/start", params: parameters }
    : {
        budget: codexThreadHistoryBudget,
        method: "thread/resume",
        params: { ...parameters, threadId: request.runtimeThreadId },
      };
};

/** The thread takes its approval policy from the launch's worker profile, or from the host posture. */
export const openThread = Effect.fn("CodexSession.openThread")(function* (
  channel: CodexSessionChannel,
  activation: ExecutorSessionActivationInput,
) {
  yield* confirmLaunchDirectory(activation);
  const request = threadRequest(activation);
  const result = yield* channel.request(request);
  const threadId = yield* threadIdFrom(activation)(result);
  const settings = codexThreadSettings(result);
  const effort = settings?.reasoningEffort;
  const appliedEffort = yield* Ref.make<AppliedEffort | undefined>(
    typeof effort === "string" ? { value: effort } : undefined,
  );
  return {
    appliedEffort,
    ...(settings?.model === undefined ? {} : { openedModel: settings.model }),
    threadId,
  };
});

export type AppliedEffort = {
  readonly defaultFor?: string;
  readonly value: string;
};

export type OpenThread = Effect.Success<ReturnType<typeof openThread>>;
