import type {
  AgentPermissionConfirmResult,
  AgentPermissionPreviewResult,
  ExecutionCatalogGetResult,
  ExecutionCommandRunResult,
  ExecutionFileReadResult,
  ExecutionPlacementCreateResult,
  ExecutionPlacementShowResult,
  ExecutionRelocationApplyResult,
  ExecutionRelocationPlanResult,
  ExecutionRelocationReconcileResult,
  ExecutionRelocationShowResult,
  ExecutionWorktreeCheckpointCreateResult,
  ExecutionWorktreeCheckpointShowResult,
  ExecutionWorktreeCreateResult,
  ExecutionWorktreeImportResult,
  ExecutionWorktreeReconcileResult,
  ExecutionWorktreeRemoveApplyResult,
  ExecutionWorktreeRemovePlanResult,
  ExecutionWorktreeStatusResult,
  IntegrationApplyClaudeCodeResult,
  IntegrationApplyCodexResult,
  IntegrationApplyPiRpcResult,
  IntegrationPlanClaudeCodeResult,
  IntegrationPlanCodexResult,
  IntegrationPlanPiRpcResult,
  IntegrationRemoveClaudeCodeResult,
  IntegrationRemoveCodexResult,
  IntegrationRemovePiRpcResult,
  IntegrationStatusClaudeCodeResult,
  IntegrationStatusCodexResult,
  IntegrationStatusPiRpcResult,
  InvocationContextShowResult,
  LiveTerminalCloseResult,
  LiveTerminalControllerAcquireResult,
  LiveTerminalControllerReleaseResult,
  LiveTerminalControllerRequestResult,
  LiveTerminalControllerRequestShowResult,
  LiveTerminalResizeResult,
  LiveTerminalSignalResult,
  LiveTerminalWriteResult,
  LocalNodeStatusResult,
  MonitorBootstrapCreateResult,
  OrchestrationDispatchShowResult,
  OrchestrationInboxCheckResult,
  OrchestrationRunListResult,
  OrchestrationTaskListResult,
  OrchestrationTaskShowResult,
  ProjectContextListResult,
  ProjectContextRecordResult,
  ProjectContextShowResult,
  ProjectListResult,
  ProjectRegisterResult,
  ProjectShowResult,
  ProtocolError,
  ProviderPoolListResult,
  ReceiptGetResult,
  SessionArchiveResult,
  SessionCreateResult,
  SessionDiffResult,
  SessionEventsListResult,
  SessionInboxAckResult,
  SessionInboxCheckResult,
  SessionListResult,
  SessionMessageSendResult,
  SessionObserveResult,
  SessionShowResult,
  SessionStartResult,
  TerminalCreateResult,
  TerminalListResult,
  TurnInterruptResult,
  TurnSendResult,
  TurnShowResult,
  TurnTokenUsage,
  TurnWaitResult,
  WorkspaceContextShowResult,
  WorkspaceExecutionConfigureResult,
  WorkspaceExecutionShowResult,
  WorkspaceListResult,
  WorkspaceMembershipAttachResult,
  WorkspaceRepositoryAttachResult,
  WorkspaceSelectResult,
  WorkspaceShowResult,
} from "@maiaos/sdk";
import type * as Effect from "effect/Effect";

import {
  type CliApprovalResult,
  formatApprovalResult,
  isApprovalResult,
} from "../approval/output/index.js";
import type { CliReceiptListResult } from "../command-receipt/index.js";
import {
  type CliConnectionResult,
  formatConnectionResult,
  isConnectionResult,
} from "../connection/output/index.js";
import {
  type CliContainerResult,
  formatContainerResult,
  isContainerResult,
} from "../container/output/index.js";
import {
  type CliHoldResult,
  formatHoldResult,
  isHoldResult,
} from "../hold/output/index.js";
import {
  type CliInteractionResult,
  formatInteractionResult,
  isInteractionResult,
} from "../interaction/output/index.js";
import type {
  CliMutationRecovery,
  CliNodeResult,
} from "../local-node/index.js";
import {
  type CliLoginListResult,
  formatLoginList,
  isLoginListResult,
} from "../login/output/index.js";
import {
  type CliCompactDelivery,
  type CliCompactQuestion,
  type CliDispatchSettleResult,
  type CliDispatchShowDispatch,
  type CliInboxAckResult,
  type CliQuestionCancelResult,
  type CliQuestionOpenResult,
  type CliQuestionReplyResult,
  type CliRunCreateResult,
  type CliRunListResult,
  type CliRunShowResult,
  projectDispatchSettleResult,
  projectDispatchShowDispatch,
  projectInboxAckResult,
  projectQuestionCancelResult,
  projectQuestionOpenResult,
  projectQuestionReplyResult,
  projectRunCreateResult,
  projectRunListResult,
  projectRunShowResult,
} from "../orchestration/output/index.js";
import {
  type CliPortLeaseResult,
  formatPortLeaseResult,
  isPortLeaseResult,
} from "../port-lease/output/index.js";
import {
  type CliPresentationResult,
  formatPresentationResult,
  isPresentationResult,
} from "../presentation/output/index.js";
import {
  type CliProjectGuardResult,
  formatProjectGuardResult,
  isProjectGuardResult,
} from "../project-guard/output/index.js";
import {
  type CliProjectMetadataResult,
  formatProjectMetadataResult,
  isProjectMetadataResult,
} from "../project-workspace/output/index.js";
import {
  type CliRunLedgerResult,
  formatRunLedgerResult,
  isRunLedgerResult,
} from "../run-ledger/output/index.js";
import {
  type CliSessionTasksResult,
  formatFailure,
  formatSessionDiff,
  formatSessionEvents,
  formatSessionList,
  formatSessionObservation,
  formatSessionTasks,
} from "../session/output/index.js";
import {
  type CliCompactStatusResult,
  projectStatusResult,
} from "../status/output/index.js";
import type {
  CliLiveTerminal,
  CliOutputAudience,
  CliTerminalEvent,
  CliTerminalEventsResult,
  CliTerminalListItem,
  CliTerminalListResult,
  CliTerminalReadResult,
  CliTerminalShowResult,
  CliTerminalShowTerminal,
} from "../terminal/output/index.js";

import type {
  CliHelpFamilyResult,
  CliHelpIndexResult,
  CliHelpResult,
} from "./help.js";
import { HELP_USAGE } from "./help.js";
import type {
  BoundedStdinRequest,
  CliArgumentError,
  PromptOptions,
} from "./input/index.js";

const EXIT_DATA_NOT_FOUND = 66;
const EXIT_USAGE = 64;
const EXIT_UNAVAILABLE = 69;
const EXIT_SOFTWARE = 70;
const EXIT_DEADLINE = 74;
const EXIT_TEMPORARY = 75;
const EXIT_OUTCOME_UNKNOWN = 76;
const EXIT_PERMISSION = 77;

export type CliIo = {
  /** A person is at the terminal and can answer prompts. */
  readonly interactive?: boolean;
  /** Asks one question; `undefined` when input ended or the question was withdrawn. */
  readonly prompt?: (
    question: string,
    options?: PromptOptions,
  ) => Effect.Effect<string | undefined>;
  readonly stderr: (text: string) => void;
  /** Reads standard input to its end within the request's bounds. */
  readonly stdin?: (
    request: BoundedStdinRequest,
  ) => Effect.Effect<string, CliArgumentError>;
  readonly stdout: (text: string) => void;
};

export type { CliHelpResult } from "./help.js";

export type CliVersionResult = {
  readonly command: "version";
  readonly name: "maia";
  readonly version: string;
};

export type CliStatusResult = {
  readonly command: "status";
  readonly node: LocalNodeStatusResult;
};

type CliContextResult = {
  readonly actorId: InvocationContextShowResult["actorId"];
  readonly allowedActions: InvocationContextShowResult["allowedActions"];
  readonly command: "context.show";
  readonly contextRevision: InvocationContextShowResult["contextRevision"];
  readonly principal: InvocationContextShowResult["principal"];
};

type CliProjectResult =
  | {
      readonly command: "project.add";
      readonly result: {
        readonly checkoutId: string;
        readonly delivery: ProjectRegisterResult["delivery"];
        readonly projectId: string;
        readonly receipt: ProjectRegisterResult["receipt"];
        readonly repositoryId: string;
        readonly workspaceId: string;
      };
    }
  | {
      readonly command: "project.context.list";
      readonly result: ProjectContextListResult;
    }
  | {
      readonly command: "project.context.record";
      readonly result: {
        readonly delivery: ProjectContextRecordResult["delivery"];
        readonly noteId: string;
        readonly projectId: string;
        readonly receipt: ProjectContextRecordResult["receipt"];
        readonly sequence: string;
      };
    }
  | {
      readonly command: "project.context.show";
      readonly result: ProjectContextShowResult;
    }
  | { readonly command: "project.list"; readonly result: ProjectListResult }
  | { readonly command: "project.show"; readonly result: ProjectShowResult };

type CliMonitorResult = {
  readonly command: "monitor";
  readonly result: MonitorBootstrapCreateResult;
};

type CliProviderResult = {
  readonly command: "provider.list";
  readonly result: {
    readonly pools: readonly ProviderPoolListResult["pools"][number][];
    readonly releaseQualified: false;
  };
};

type CliWorkspaceResult =
  | {
      readonly command: "workspace.context.show";
      readonly result: WorkspaceContextShowResult;
    }
  | {
      readonly command: "workspace.execution.configure";
      readonly result: {
        readonly binding?: WorkspaceExecutionConfigureResult["binding"];
        readonly delivery: WorkspaceExecutionConfigureResult["delivery"];
        readonly receipt: WorkspaceExecutionConfigureResult["receipt"];
        readonly resolution: WorkspaceExecutionConfigureResult["resolution"];
        readonly workspaceId: string;
        readonly workspaceRevision: string;
      };
    }
  | {
      readonly command: "workspace.execution.show";
      readonly result: WorkspaceExecutionShowResult;
    }
  | {
      readonly command: "workspace.list";
      readonly result: WorkspaceListResult;
    }
  | {
      readonly command: "workspace.membership.attach";
      readonly result: WorkspaceMembershipAttachResult;
    }
  | {
      readonly command: "workspace.repo.add";
      readonly result: {
        readonly checkoutId: string;
        readonly delivery: WorkspaceRepositoryAttachResult["delivery"];
        readonly receipt: WorkspaceRepositoryAttachResult["receipt"];
        readonly repositoryId: string;
        readonly workspaceId: string;
        readonly workspaceRevision: string;
      };
    }
  | {
      readonly command: "workspace.select";
      readonly result: WorkspaceSelectResult;
    }
  | {
      readonly command: "workspace.show";
      readonly result: WorkspaceShowResult;
    };

type CliReceiptResult =
  | CliReceiptListResult
  | {
      readonly command: "receipt.show";
      readonly result: ReceiptGetResult;
    };

type CliIntegrationApplyResult =
  | IntegrationApplyClaudeCodeResult
  | IntegrationApplyCodexResult
  | IntegrationApplyPiRpcResult;
type CliIntegrationPlanResult =
  | IntegrationPlanClaudeCodeResult
  | IntegrationPlanCodexResult
  | IntegrationPlanPiRpcResult;
type CliIntegrationRemoveResult =
  | IntegrationRemoveClaudeCodeResult
  | IntegrationRemoveCodexResult
  | IntegrationRemovePiRpcResult;
type CliIntegrationStatusResult =
  | IntegrationStatusClaudeCodeResult
  | IntegrationStatusCodexResult
  | IntegrationStatusPiRpcResult;

type CliIntegrationResult =
  | {
      readonly command: "integration.apply";
      readonly result: CliIntegrationApplyResult;
    }
  | {
      readonly command: "integration.plan";
      readonly result: CliIntegrationPlanResult;
    }
  | {
      readonly command: "integration.remove";
      readonly result: CliIntegrationRemoveResult;
    }
  | {
      readonly command: "integration.status";
      readonly result: CliIntegrationStatusResult;
    };

type CliSessionInboxCheckDelivery = {
  readonly attemptCount: number;
  readonly deliveryId: string;
  readonly firstCheckedAt?: string;
  readonly lastCheckedAt?: string;
  readonly mailboxId: string;
  readonly message: SessionInboxCheckResult["deliveries"][number]["message"];
  readonly sequence: string;
};

type CliSessionResult =
  | {
      readonly command: "session.agent-permission.confirm";
      readonly result: AgentPermissionConfirmResult;
    }
  | {
      readonly command: "session.agent-permission.preview";
      readonly result: AgentPermissionPreviewResult;
    }
  | {
      readonly command: "session.archive";
      readonly result: {
        readonly archive: SessionArchiveResult["archive"];
        readonly delivery: SessionArchiveResult["delivery"];
        readonly receipt: SessionArchiveResult["receipt"];
        readonly revision: string;
        readonly sessionId: string;
        readonly state: SessionArchiveResult["session"]["state"];
      };
    }
  | {
      readonly command: "session.create";
      readonly result: {
        readonly delivery: SessionCreateResult["delivery"];
        readonly executor?: SessionCreateResult["session"]["executor"];
        readonly receipt: SessionCreateResult["receipt"];
        readonly sessionId: string;
        readonly state: SessionCreateResult["session"]["state"];
        readonly workspaceId: string;
        readonly workspaceRevision: string;
        readonly worktree?: SessionCreateResult["session"]["worktree"];
      };
    }
  | {
      readonly command: "session.create.tasks";
      readonly result: CliSessionTasksResult;
    }
  | { readonly command: "session.diff"; readonly result: SessionDiffResult }
  | {
      readonly command: "session.events";
      readonly result: SessionEventsListResult;
    }
  | {
      readonly command: "session.inbox.ack";
      readonly result: {
        readonly delivery: SessionInboxAckResult["delivery"];
        readonly deliveryRecord: {
          readonly acknowledgedAt: string;
          readonly acknowledgingSessionId: string;
          readonly deliveryId: string;
          readonly mailboxId: string;
          readonly messageId: string;
          readonly sequence: string;
        };
        readonly mailboxId: string;
        readonly mailboxRevision: string;
        readonly receipt: SessionInboxAckResult["receipt"];
      };
    }
  | {
      readonly command: "session.inbox.check";
      readonly result: {
        readonly count: number;
        readonly deliveries: readonly CliSessionInboxCheckDelivery[];
        readonly mailboxId: string;
        readonly mailboxRevision: string;
      };
    }
  | { readonly command: "session.list"; readonly result: SessionListResult }
  | {
      readonly command: "session.message.send";
      readonly result: {
        readonly delivery: SessionMessageSendResult["delivery"];
        readonly deliveryId: string;
        readonly mailboxId: string;
        readonly message: Omit<
          SessionMessageSendResult["message"],
          "body" | "schemaVersion" | "subject"
        >;
        readonly receipt: SessionMessageSendResult["receipt"];
        readonly sequence: string;
      };
    }
  | {
      readonly command: "session.observe";
      readonly result: SessionObserveResult;
    }
  | {
      readonly command: "session.resume" | "session.start" | "session.stop";
      readonly result: {
        readonly delivery: SessionStartResult["delivery"];
        readonly receipt: SessionStartResult["receipt"];
        readonly revision: string;
        readonly sessionId: string;
        readonly state: SessionStartResult["session"]["state"];
      };
    }
  | { readonly command: "session.show"; readonly result: SessionShowResult };

type CliTurnResult =
  | {
      readonly command: "turn.interrupt";
      readonly result: {
        readonly delivery: TurnInterruptResult["delivery"];
        readonly receipt: TurnInterruptResult["receipt"];
        readonly revision: string;
        readonly sessionId: string;
        readonly state: TurnInterruptResult["turn"]["state"];
        readonly turnId: string;
      };
    }
  | {
      readonly command: "turn.send";
      readonly result: {
        readonly delivery: TurnSendResult["delivery"];
        readonly receipt: TurnSendResult["receipt"];
        readonly revision: string;
        readonly sessionId: string;
        readonly state: TurnSendResult["turn"]["state"];
        readonly turnId: string;
      };
    }
  | {
      readonly command: "turn.show";
      readonly result:
        | (TurnShowResult & { readonly contentIncluded: true })
        | {
            readonly contentIncluded: false;
            readonly method: "turn.show";
            readonly turn: {
              readonly failureReason?: string;
              readonly id: string;
              readonly inputBytes: number;
              readonly responseBytes?: number;
              readonly revision: string;
              readonly sessionId: string;
              readonly sessionRevision: string;
              readonly state: TurnShowResult["turn"]["state"];
              readonly tokenUsage?: TurnTokenUsage;
            };
          };
    }
  | { readonly command: "turn.wait"; readonly result: TurnWaitResult };

type UnavailableTerminal = Extract<
  TerminalListResult["items"][number],
  { readonly state: "unavailable" }
>;

type UnavailableTerminalCreateResult = Extract<
  TerminalCreateResult,
  { readonly accepted: false }
>;
type InteractiveTerminalCreateResult = Exclude<
  TerminalCreateResult,
  UnavailableTerminalCreateResult
>;

type CliTerminalResult =
  | CliTerminalEventsResult<CliOutputAudience>
  | CliTerminalListResult<CliOutputAudience>
  | CliTerminalReadResult
  | CliTerminalShowResult<CliOutputAudience>
  | {
      readonly command: "terminal.close";
      readonly result: LiveTerminalCloseResult;
    }
  | {
      readonly command: "terminal.controller.acquire";
      readonly result: LiveTerminalControllerAcquireResult;
    }
  | {
      readonly command: "terminal.controller.release";
      readonly result: LiveTerminalControllerReleaseResult;
    }
  | {
      readonly command: "terminal.controller.request";
      readonly result: LiveTerminalControllerRequestResult;
    }
  | {
      readonly command: "terminal.controller.request.show";
      readonly result: LiveTerminalControllerRequestShowResult;
    }
  | {
      readonly command: "terminal.create";
      readonly result:
        | InteractiveTerminalCreateResult
        | {
            readonly accepted: false;
            readonly delivery: UnavailableTerminalCreateResult["delivery"];
            readonly receipt: UnavailableTerminalCreateResult["receipt"];
            readonly state: UnavailableTerminal["state"];
            readonly terminalId: string;
            readonly unavailability: UnavailableTerminal["unavailability"];
            readonly workspaceId: string;
            readonly workspaceRevision: string;
          };
    }
  | {
      readonly command: "terminal.input.write";
      readonly result: LiveTerminalWriteResult;
    }
  | {
      readonly command: "terminal.resize";
      readonly result: LiveTerminalResizeResult;
    }
  | {
      readonly command: "terminal.signal";
      readonly result: LiveTerminalSignalResult;
    };

type CliInboxCheckItem = {
  readonly body: OrchestrationInboxCheckResult["items"][number]["message"]["body"];
  readonly deliveryId: OrchestrationInboxCheckResult["items"][number]["id"];
  readonly mailboxId: OrchestrationInboxCheckResult["items"][number]["mailboxId"];
  readonly sequence: OrchestrationInboxCheckResult["items"][number]["sequence"];
  readonly subject: OrchestrationInboxCheckResult["items"][number]["message"]["subject"];
  readonly type: OrchestrationInboxCheckResult["items"][number]["message"]["type"];
};

type CliInboxCheckResult = {
  readonly command: "run.inbox.check";
  readonly count: number;
  readonly items: readonly CliInboxCheckItem[];
  readonly mailboxId: OrchestrationInboxCheckResult["mailbox"]["id"];
  readonly mailboxRevision: OrchestrationInboxCheckResult["mailbox"]["revision"];
  readonly owner: OrchestrationInboxCheckResult["mailbox"]["owner"];
  readonly runId: OrchestrationInboxCheckResult["mailbox"]["runId"];
};

type CliTaskListItem = {
  readonly clientKey: OrchestrationTaskListResult["items"][number]["clientKey"];
  readonly dependencyTaskIds: OrchestrationTaskListResult["items"][number]["dependencyTaskIds"];
  readonly id: OrchestrationTaskListResult["items"][number]["id"];
  readonly revision: OrchestrationTaskListResult["items"][number]["revision"];
  readonly state: OrchestrationTaskListResult["items"][number]["state"];
};

type CliTaskListResult = {
  readonly command: "run.task.list";
  readonly count: number;
  readonly items: readonly CliTaskListItem[];
  readonly nextCursor?: OrchestrationTaskListResult["nextCursor"];
  readonly runId: OrchestrationTaskListResult["runId"];
};

type CliTaskShowTask = {
  readonly clientKey: OrchestrationTaskShowResult["task"]["clientKey"];
  readonly dependencyTaskIds: OrchestrationTaskShowResult["task"]["dependencyTaskIds"];
  readonly id: OrchestrationTaskShowResult["task"]["id"];
  readonly objective: OrchestrationTaskShowResult["task"]["objective"];
  readonly revision: OrchestrationTaskShowResult["task"]["revision"];
  readonly runId: OrchestrationTaskShowResult["task"]["runId"];
  readonly state: OrchestrationTaskShowResult["task"]["state"];
};

type CliTaskShowResult = {
  readonly command: "run.task.show";
  readonly task: CliTaskShowTask;
};

type CliDispatchShowResult = {
  readonly command: "run.dispatch.show";
  readonly dispatch: CliDispatchShowDispatch;
};

type CliOrchestrationResult =
  | CliDispatchSettleResult
  | CliDispatchShowResult
  | CliInboxAckResult
  | CliInboxCheckResult
  | CliQuestionCancelResult
  | CliQuestionOpenResult
  | CliQuestionReplyResult
  | CliRunCreateResult
  | CliRunListResult
  | CliRunShowResult
  | CliTaskListResult
  | CliTaskShowResult;

type CliLoginResult = {
  readonly command: "login";
  readonly providerId: string;
};

export type CliSuccessResult =
  | CliApprovalResult
  | CliCompactStatusResult
  | CliConnectionResult
  | CliContainerResult
  | CliContextResult
  | CliHelpResult
  | CliHoldResult
  | CliIntegrationResult
  | CliInteractionResult
  | CliLoginListResult
  | CliLoginResult
  | CliMonitorResult
  | CliOrchestrationResult
  | CliPortLeaseResult
  | CliPresentationResult
  | CliProjectGuardResult
  | CliProjectMetadataResult
  | CliProjectResult
  | CliProviderResult
  | CliReceiptResult
  | CliRunLedgerResult
  | CliSessionResult
  | CliStatusResult
  | CliTerminalResult
  | CliTurnResult
  | CliVersionResult
  | CliWorkspaceResult
  | {
      readonly command: "execution.catalog";
      readonly result: ExecutionCatalogGetResult;
    }
  | {
      readonly command: "execution.checkpoint.create";
      readonly result: ExecutionWorktreeCheckpointCreateResult;
    }
  | {
      readonly command: "execution.checkpoint.show";
      readonly result: ExecutionWorktreeCheckpointShowResult;
    }
  | {
      readonly command: "execution.command.run";
      readonly result: ExecutionCommandRunResult;
    }
  | {
      readonly command: "execution.file.read";
      readonly result: ExecutionFileReadResult;
    }
  | {
      readonly command: "execution.placement.create";
      readonly result: ExecutionPlacementCreateResult;
    }
  | {
      readonly command: "execution.placement.show";
      readonly result: ExecutionPlacementShowResult;
    }
  | {
      readonly command: "execution.relocation.apply";
      readonly result: ExecutionRelocationApplyResult;
    }
  | {
      readonly command: "execution.relocation.plan";
      readonly result: ExecutionRelocationPlanResult;
    }
  | {
      readonly command: "execution.relocation.reconcile";
      readonly result: ExecutionRelocationReconcileResult;
    }
  | {
      readonly command: "execution.relocation.show";
      readonly result: ExecutionRelocationShowResult;
    }
  | {
      readonly command: "execution.worktree.create";
      readonly result: ExecutionWorktreeCreateResult;
    }
  | {
      readonly command: "execution.worktree.import";
      readonly result: ExecutionWorktreeImportResult;
    }
  | {
      readonly command: "execution.worktree.reconcile";
      readonly result: ExecutionWorktreeReconcileResult;
    }
  | {
      readonly command: "execution.worktree.remove.apply";
      readonly result: ExecutionWorktreeRemoveApplyResult;
    }
  | {
      readonly command: "execution.worktree.remove.plan";
      readonly result: ExecutionWorktreeRemovePlanResult;
    }
  | {
      readonly command: "execution.worktree.status";
      readonly result: ExecutionWorktreeStatusResult;
    };

export type CliSuccessOutput = {
  readonly ok: true;
  readonly result: CliSuccessResult;
};

export type CliErrorOutput = {
  readonly error: ProtocolError;
  readonly ok: false;
  readonly recovery?: CliMutationRecovery;
};

type OutputContext = {
  readonly io: CliIo;
  readonly json: boolean;
};

type ErrorContext = OutputContext & {
  readonly recovery?: CliMutationRecovery;
};

const isHelpFamilyResult = (
  result: CliHelpResult,
): result is CliHelpFamilyResult => "family" in result;

const formatHumanHelpIndex = (result: CliHelpIndexResult): string => {
  const commandLines = result.commands
    .map((command) => `  ${command.name.padEnd(12)}${command.summary}`)
    .join("\n");
  return `Maia CLI ${result.version}\n\nUsage:\n  ${HELP_USAGE.join("\n  ")}\n\nCallable commands:\n${commandLines}\n\nCommands use the SDK and the same durable node state.\n`;
};

const formatHumanHelp = (result: CliHelpResult): string => {
  if (!isHelpFamilyResult(result)) return formatHumanHelpIndex(result);
  if (result.usage.length === 0) {
    return `Maia CLI ${result.version}\n\nNo usage rows for that command family.\n`;
  }
  return `Maia CLI ${result.version}\n\nUsage:\n  ${result.usage.map((row) => row.usage).join("\n  ")}\n`;
};

const processResourceNextStep = (
  nextStep: LocalNodeStatusResult["processResources"]["nextStep"],
): string => {
  switch (nextStep) {
    case "close_idle_terminal":
      return "close an idle Maia terminal, then retry";
    case "inspect_cleanup_unknown":
      return "inspect cleanup-unknown terminals and processes before restart";
    case "inspect_observed_pressure":
      return "inspect per-tree pressure warnings; termination stays disabled";
    case "none":
      return "none";
    case "verify_native_host":
      return "verify the native process host";
  }
};

const formatObservedMetric = (
  label: string,
  metric: LocalNodeStatusResult["processResources"]["observations"]["cpuTimeMilliseconds"],
): string =>
  `${label} ${metric.state}${metric.maximumValue === undefined ? "" : ` max ${String(metric.maximumValue)}`}; budget ${metric.budget}; ${String(metric.warningTrees)} warning`;

const formatHumanStatus = (result: CliStatusResult): string => {
  const { node } = result;
  const resources = node.processResources;
  const observed = resources.observations;
  return `Maia node ${node.lifecycle}\n  profile: ${node.profile}\n  pid: ${String(node.pid)}\n  instance: ${node.instanceId}\n  storage: ${node.storage.integrity} (${node.storage.journalMode})\n  process resources: ${resources.pressure} (${resources.capability.mode}; hard limits ${resources.capability.hardLimitEnforcement}; release qualified ${String(resources.capability.releaseQualified)})\n  admission: ${resources.admission.state}; ${String(resources.admission.usedTrees)}/${String(resources.admission.capacity)} used; ${String(resources.admission.availableTrees)} available; ${String(resources.admission.queuedSpawns)} queued\n  ownership: ${String(resources.activeTrees)} active; ${String(resources.fencedTrees)} fenced; ${String(resources.cleanupUnknownTrees)} cleanup unknown; ${String(resources.supervision.watcherFibers)} watcher fibers\n  latest target observations: ${[
    formatObservedMetric("cpu-ms", observed.cpuTimeMilliseconds),
    formatObservedMetric("rss-bytes", observed.rssBytes),
    formatObservedMetric("peak-rss-bytes", observed.observedPeakRssBytes),
    formatObservedMetric("processes", observed.processCount),
    formatObservedMetric("fds", observed.fileDescriptorCount),
    formatObservedMetric("io-read-bytes", observed.ioReadBytes),
    formatObservedMetric("io-write-bytes", observed.ioWriteBytes),
  ].join(
    "; ",
  )}\n  observed-pressure termination: ${resources.capability.observedPressureTermination}; samples are advisory, not hard enforcement or automatic kill\n  inspect: --json compact; SDK lossless\n  next step: ${processResourceNextStep(resources.nextStep)}\n`;
};

const formatIntegration = (result: CliIntegrationResult): string => {
  switch (result.command) {
    case "integration.plan": {
      const target = result.result.plan.target;
      const digest =
        target.adapter === "pi-rpc"
          ? target.packageClosure.closureSha256
          : target.executableSha256;
      return `${result.result.integration}\tplanned\t${result.result.plan.planId}\t${result.result.plan.expiresAt}\t${digest}\n`;
    }
    case "integration.apply":
      return `${result.result.integration}\t${result.result.authorization.state}\t${result.result.authorization.revision}\n`;
    case "integration.remove":
      return `${result.result.integration}\t${result.result.outcome}\t${result.result.authorization.revision}\n`;
    case "integration.status": {
      const item = result.result.items[0];
      return item.authorizationAvailable
        ? `${result.result.integration}\t${item.authorization.state}\t${item.authorization.revision}\t${item.nextAction}${item.nextAction === "inspect_cleanup_unknown" ? `\nnext: end any ${result.result.integration} or maia-process-host process left from before a crash, then maia integration ${result.result.integration} remove, plan and apply` : ""}\n`
        : `${result.result.integration}\tunavailable\t${item.reason}\t${item.nextAction}\n`;
    }
  }
};

const isTerminalControl = (character: string): boolean => {
  const point = character.codePointAt(0);
  return (
    point !== undefined &&
    (point <= 31 ||
      (point >= 127 && point <= 159) ||
      point === 8232 ||
      point === 8233)
  );
};

const formatTerminalCell = (value: string): string =>
  Array.from(value, (character) =>
    isTerminalControl(character) ? "�" : character,
  ).join("");

const formatRows = <TValue>(
  items: readonly TValue[],
  format: (value: TValue) => string,
): string => `${items.map(format).join("\n")}${items.length > 0 ? "\n" : ""}`;

const tab = (values: readonly unknown[]): string => values.join("\t");

const formatProjectList = (result: ProjectListResult): string =>
  formatRows(
    result.items,
    (project: ProjectListResult["items"][number]) =>
      `${project.id}\t${formatTerminalCell(project.name)}\t${project.revision}`,
  );

const formatProjectContextList = (result: ProjectContextListResult): string =>
  formatRows(
    result.items,
    (note: ProjectContextListResult["items"][number]) =>
      `${note.id}\t${note.sequence}\t${formatTerminalCell(note.body)}`,
  );

const formatWorkspaceList = (result: WorkspaceListResult): string =>
  formatRows(
    result.items,
    (workspace: WorkspaceListResult["items"][number]) =>
      `${workspace.id}\t${formatTerminalCell(workspace.name)}\t${workspace.kind}\t${workspace.revision}`,
  );

const formatSessionInbox = (
  deliveries: Extract<
    CliSessionResult,
    { readonly command: "session.inbox.check" }
  >["result"]["deliveries"],
): string =>
  formatRows(
    deliveries,
    (delivery) =>
      `${delivery.deliveryId}\t${delivery.sequence}\t${formatTerminalCell(delivery.message.senderSessionId)}\t${formatTerminalCell(delivery.message.subject)}\t${formatTerminalCell(delivery.message.body)}`,
  );

/** The new Session, its account, and the worktree branch of a coding Session. */
const formatSessionCreation = (
  result: Extract<
    CliSessionResult,
    { readonly command: "session.create" }
  >["result"],
): string =>
  `${tab([
    result.sessionId,
    ...(result.executor === undefined ? [] : [result.executor.connectionId]),
    ...(result.worktree === undefined
      ? []
      : [result.workspaceId, result.worktree.branch]),
  ])}\n`;

const formatCodingSession = (
  result: Extract<
    CliSessionResult,
    {
      readonly command:
        | "session.archive"
        | "session.create"
        | "session.create.tasks"
        | "session.diff";
    }
  >,
): string => {
  if (result.command === "session.create")
    return formatSessionCreation(result.result);
  if (result.command === "session.create.tasks")
    return formatSessionTasks(result.result);
  if (result.command === "session.diff")
    return formatSessionDiff(result.result);
  const { archive, revision, sessionId, state } = result.result;
  return `${tab([sessionId, state, revision, archive.branch, archive.snapshot, archive.pruneAfter])}\n`;
};

const formatAgentPermission = (
  result: Extract<
    CliSessionResult,
    {
      readonly command:
        "session.agent-permission.confirm" | "session.agent-permission.preview";
    }
  >,
): string =>
  result.command === "session.agent-permission.preview"
    ? `${result.result.sessionId}\t${result.result.expiresAt}\n`
    : `${result.result.receipt.receiptId}\t${result.result.delivery}\n`;

const formatSessionSuccess = (result: CliSessionResult): string => {
  switch (result.command) {
    case "session.agent-permission.confirm":
    case "session.agent-permission.preview":
      return formatAgentPermission(result);
    case "session.archive":
    case "session.create":
    case "session.create.tasks":
    case "session.diff":
      return formatCodingSession(result);
    case "session.events":
      return formatSessionEvents(result.result.items);
    case "session.inbox.ack":
      return `${result.result.deliveryRecord.deliveryId}\t${result.result.delivery}\t${result.result.mailboxRevision}\n`;
    case "session.inbox.check":
      return formatSessionInbox(result.result.deliveries);
    case "session.list":
      return formatSessionList(result.result);
    case "session.message.send":
      return `${result.result.deliveryId}\t${result.result.delivery}\t${result.result.sequence}\n`;
    case "session.observe":
      return formatSessionObservation(result.result);
    case "session.show":
      return `${result.result.session.id}\t${result.result.session.state}\t${result.result.session.workspaceId}\n${formatFailure(result.result.session.failure)}`;
    case "session.resume":
    case "session.start":
    case "session.stop":
      return `${result.result.sessionId}\t${result.result.state}\t${result.result.revision}\n`;
  }
};

const formatWorkspaceSuccess = (result: CliWorkspaceResult): string => {
  switch (result.command) {
    case "workspace.context.show":
      return `${result.result.workspace.id}\t${result.result.workspace.revision}\t${result.result.context.contextRevision}\t${result.result.context.systemPromptInput.focus.projectId}\t${result.result.context.systemPromptInput.focus.repositoryId}\n`;
    case "workspace.execution.configure":
      return `${result.result.workspaceId}\t${result.result.workspaceRevision}\t${result.result.resolution.status}\t${result.result.resolution.reason}\n`;
    case "workspace.execution.show":
      return `${result.result.workspace.id}\t${result.result.workspace.revision}\t${result.result.resolution.status}\t${result.result.resolution.reason}\n`;
    case "workspace.list":
      return formatWorkspaceList(result.result);
    case "workspace.membership.attach":
      return `${result.result.membership.workspaceId}\t${result.result.workspace.revision}\t${result.result.context.contextRevision}\t${result.result.membership.projectId}\t${result.result.membership.repositoryId}\t${result.result.delivery}\t${result.result.receipt.receiptId}\n`;
    case "workspace.repo.add":
      return `${result.result.repositoryId}\n`;
    case "workspace.select":
      return `${result.result.workspace.id}\t${result.result.workspace.revision}\t${result.result.context.contextRevision}\t${result.result.context.systemPromptInput.focus.projectId}\t${result.result.context.systemPromptInput.focus.repositoryId}\t${result.result.delivery}\t${result.result.receipt.receiptId}\n`;
    case "workspace.show":
      return `${result.result.workspace.id}\t${formatTerminalCell(result.result.workspace.name)}\t${result.result.workspace.revision}\n`;
  }
};

const formatTurnSuccess = (result: CliTurnResult): string => {
  switch (result.command) {
    case "turn.interrupt":
    case "turn.send":
      return `${result.result.turnId}\t${result.result.state}\t${result.result.revision}\n`;
    case "turn.show": {
      const turn = result.result.turn;
      return `${turn.id}\t${turn.state}\t${turn.revision}\t${turn.sessionId}\n${"failure" in turn ? formatFailure(turn.failure, turn.state) : ""}`;
    }
    case "turn.wait":
      return result.result.turns
        .map(
          (turn) =>
            `${tab([turn.id, turn.state, turn.revision, turn.sessionId, ...(turn.failureReason === undefined ? [] : [turn.failureReason])])}\n${turn.state === "failed" || turn.state === "outcome-unknown" ? formatFailure(turn.failure, turn.state) : ""}`,
        )
        .join("");
  }
};

const isHumanLiveTerminal = (
  terminal:
    | CliTerminalListItem<CliOutputAudience>
    | CliTerminalShowTerminal<CliOutputAudience>,
): terminal is CliLiveTerminal<"human"> =>
  terminal.state !== "unavailable" && "capability" in terminal;

const formatTerminalProjection = (
  terminal:
    | CliTerminalListItem<CliOutputAudience>
    | CliTerminalShowTerminal<CliOutputAudience>,
): string => {
  if (terminal.state === "unavailable") {
    return `${formatTerminalCell(terminal.id)}\t${formatTerminalCell(terminal.state)}\t${formatTerminalCell(terminal.unavailability.code)}\t${formatTerminalCell(terminal.workspaceId)}`;
  }
  if (!isHumanLiveTerminal(terminal)) {
    throw new Error("Human live terminal TSV requires capability.tier.");
  }
  return `${formatTerminalCell(terminal.id)}\t${formatTerminalCell(terminal.state)}\t${formatTerminalCell(terminal.capability.tier)}\t${formatTerminalCell(terminal.workspaceId)}`;
};

export const formatTerminalList = (
  result: CliTerminalListResult<CliOutputAudience>,
): string => formatRows(result.items, formatTerminalProjection);

export const formatTerminalShow = (
  result: CliTerminalShowResult<CliOutputAudience>,
): string => `${formatTerminalProjection(result.terminal)}\n`;

const isHumanLegacyEvent = (
  event: CliTerminalEvent<CliOutputAudience>,
): event is Extract<
  CliTerminalEvent<"human">,
  { readonly unavailability: unknown }
> => "unavailability" in event && "globalCursor" in event;

const formatTerminalEvent = (
  event: CliTerminalEvent<CliOutputAudience>,
): string => {
  if ("unavailability" in event) {
    if (!isHumanLegacyEvent(event)) {
      throw new Error("Human legacy terminal event TSV requires globalCursor.");
    }
    return `${formatTerminalCell(event.cursor)}\t${formatTerminalCell(event.type)}\t${formatTerminalCell(event.globalCursor)}`;
  }
  return `${formatTerminalCell(event.cursor)}\t${formatTerminalCell(event.type)}`;
};

export const formatTerminalEvents = (
  result: CliTerminalEventsResult<CliOutputAudience>,
): string => formatRows(result.items, formatTerminalEvent);

export const formatTerminalRead = (result: CliTerminalReadResult): string =>
  formatRows(
    result.items,
    (chunk) => `${formatTerminalCell(chunk.cursor)}\t${chunk.bytesBase64}`,
  );

const formatTerminalSuccess = (result: CliTerminalResult): string => {
  switch (result.command) {
    case "terminal.create":
      return "accepted" in result.result && !result.result.accepted
        ? `${result.result.terminalId}\t${result.result.state}\t${result.result.unavailability.code}\n`
        : `${JSON.stringify(result.result)}\n`;
    case "terminal.close":
    case "terminal.controller.acquire":
    case "terminal.controller.release":
    case "terminal.controller.request":
    case "terminal.controller.request.show":
    case "terminal.input.write":
    case "terminal.resize":
    case "terminal.signal":
      return `${JSON.stringify(result.result)}\n`;
    case "terminal.events":
      return formatTerminalEvents(result);
    case "terminal.list":
      return formatTerminalList(result);
    case "terminal.read":
      return formatTerminalRead(result);
    case "terminal.show":
      return formatTerminalShow(result);
  }
};

const formatProjectSuccess = (result: CliProjectResult): string => {
  switch (result.command) {
    case "project.add":
      return `${result.result.projectId}\n`;
    case "project.list":
      return formatProjectList(result.result);
    case "project.show":
      return `${result.result.project.id}\t${formatTerminalCell(result.result.project.name)}\t${result.result.project.revision}\n`;
    case "project.context.record":
      return `${result.result.noteId}\n`;
    case "project.context.list":
      return formatProjectContextList(result.result);
    case "project.context.show":
      return `${result.result.note.id}\t${result.result.note.sequence}\t${formatTerminalCell(result.result.note.body)}\n`;
  }
};

type CliNodeSuccessResult = Exclude<
  CliSuccessResult,
  | CliApprovalResult
  | CliCompactStatusResult
  | CliConnectionResult
  | CliContainerResult
  | CliHelpResult
  | CliHoldResult
  | CliInteractionResult
  | CliLoginListResult
  | CliLoginResult
  | CliPortLeaseResult
  | CliPresentationResult
  | CliProjectGuardResult
  | CliProjectMetadataResult
  | CliRunLedgerResult
  | CliStatusResult
  | CliVersionResult
>;

const isProjectResult = (
  result: CliNodeSuccessResult,
): result is CliProjectResult => result.command.startsWith("project.");

const isOrchestrationResult = (
  result: CliNodeSuccessResult,
): result is CliOrchestrationResult => result.command.startsWith("run.");

const isProviderResult = (
  result: CliNodeSuccessResult,
): result is CliProviderResult => result.command === "provider.list";

const isSessionResult = (
  result: CliNodeSuccessResult,
): result is CliSessionResult => result.command.startsWith("session.");

const isTerminalResult = (
  result: CliNodeSuccessResult,
): result is CliTerminalResult => result.command.startsWith("terminal.");

const isTurnResult = (result: CliNodeSuccessResult): result is CliTurnResult =>
  result.command.startsWith("turn.");

const isWorkspaceResult = (
  result: CliNodeSuccessResult,
): result is CliWorkspaceResult => result.command.startsWith("workspace.");

export const formatInboxAck = (result: CliInboxAckResult): string =>
  `${tab([
    result.command,
    result.receipt.commandId,
    result.runId,
    result.owner.kind,
    result.owner.id,
    result.mailboxRevision,
    result.receipt.state,
  ])}\n${tab([
    result.delivery.deliveryId,
    result.delivery.sequence,
    result.delivery.type,
    formatTerminalCell(result.delivery.subject),
  ])}\n`;

const formatInboxCheck = (result: CliInboxCheckResult): string => {
  const header = tab([
    result.command,
    result.runId,
    result.owner.kind,
    result.owner.id,
    String(result.count),
    result.mailboxRevision,
  ]);
  if (result.items.length === 0) return `${header}\n`;
  return `${header}\n${result.items
    .map((item) =>
      tab([
        item.deliveryId,
        item.sequence,
        item.type,
        formatTerminalCell(item.subject),
      ]),
    )
    .join("\n")}\n`;
};

export const formatReceiptList = (result: CliReceiptListResult): string => {
  const header = tab([
    result.command,
    String(result.count),
    result.nextCursor ?? "-",
  ]);
  if (result.items.length === 0) return `${header}\n`;
  return `${header}\n${result.items
    .map((item) =>
      tab([
        item.commandId,
        item.method,
        item.state,
        item.target.type,
        item.target.id,
      ]),
    )
    .join("\n")}\n`;
};

export const formatRunList = (result: CliRunListResult): string => {
  const header = tab([
    result.command,
    result.workspaceId,
    String(result.count),
    result.nextCursor ?? "-",
  ]);
  if (result.items.length === 0) return `${header}\n`;
  return `${header}\n${result.items
    .map((item) =>
      tab([
        item.id,
        item.state,
        item.revision,
        item.terminalId,
        item.rootTaskId,
        item.dispatchTaskId,
      ]),
    )
    .join("\n")}\n`;
};

const formatTaskList = (result: CliTaskListResult): string => {
  const header = tab([
    result.command,
    result.runId,
    String(result.count),
    result.nextCursor ?? "-",
  ]);
  if (result.items.length === 0) return `${header}\n`;
  return `${header}\n${result.items
    .map((item) => tab([item.id, item.clientKey, item.state, item.revision]))
    .join("\n")}\n`;
};

const formatTaskShow = (result: CliTaskShowResult): string =>
  [
    tab([
      result.command,
      result.task.runId,
      result.task.id,
      result.task.clientKey,
      result.task.state,
      result.task.revision,
    ]),
    formatTerminalCell(result.task.objective),
    "",
  ].join("\n");

const formatDispatchShow = (result: CliDispatchShowResult): string => {
  const header = tab([
    result.command,
    result.dispatch.runId,
    result.dispatch.id,
    result.dispatch.taskId,
    result.dispatch.state,
    result.dispatch.revision,
  ]);
  if (
    result.dispatch.state !== "failed" ||
    result.dispatch.failure === undefined
  ) {
    return `${header}\n`;
  }
  return `${header}\n${result.dispatch.failure.code}\t${result.dispatch.failure.platform}\n`;
};

const formatFailedDispatchLine = (dispatch: CliDispatchShowDispatch): string =>
  dispatch.state === "failed" && dispatch.failure !== undefined
    ? `${dispatch.failure.code}\t${dispatch.failure.platform}\n`
    : "";

const formatMailboxLines = (
  mailboxes: CliRunShowResult["aggregate"]["mailboxes"],
): string =>
  `${mailboxes.map((mailbox) => `${mailbox.owner.kind}\t${mailbox.id}\t${mailbox.revision}`).join("\n")}\n`;

const formatQuestionLines = (
  question: CliCompactQuestion | undefined,
): string => {
  if (question === undefined) return "";
  const lines = [
    `${question.id}\t${question.state}\t${question.revision}`,
    formatTerminalCell(question.subject),
    formatTerminalCell(question.body),
  ];
  if (question.state === "answered" && question.answer !== undefined) {
    lines.push(formatTerminalCell(question.answer));
  }
  return `${lines.join("\n")}\n`;
};

const formatDeliveryLine = (
  delivery: CliCompactDelivery | undefined,
): string =>
  delivery === undefined
    ? ""
    : `${delivery.deliveryId}\t${delivery.sequence}\t${delivery.type}\t${formatTerminalCell(delivery.subject)}\n`;

const formatCompactAggregateBody = (
  aggregate: CliRunShowResult["aggregate"],
  delivery?: CliCompactDelivery,
): string =>
  `${formatFailedDispatchLine(aggregate.dispatch)}${formatMailboxLines(aggregate.mailboxes)}${formatQuestionLines(aggregate.question)}${formatDeliveryLine(delivery)}`;

export const formatRunShow = (result: CliRunShowResult): string =>
  `${tab([
    result.command,
    result.aggregate.run.id,
    result.aggregate.run.state,
    result.aggregate.run.revision,
    result.aggregate.dispatch.id,
    result.aggregate.dispatch.state,
    result.aggregate.dispatch.revision,
  ])}\n${formatCompactAggregateBody(result.aggregate)}`;

export const formatRunCreate = (result: CliRunCreateResult): string =>
  `${tab([
    result.command,
    result.delivery,
    result.receipt.commandId,
    result.aggregate.run.id,
    result.aggregate.run.revision,
    result.aggregate.dispatch.id,
    result.aggregate.dispatch.revision,
  ])}\n${formatCompactAggregateBody(result.aggregate, result.initialDelivery)}`;

const formatQuestionMutation = (
  result: CliQuestionOpenResult | CliQuestionReplyResult,
): string =>
  `${tab([
    result.command,
    result.receipt.commandId,
    result.aggregate.run.id,
    result.aggregate.question?.id ?? "",
    result.aggregate.question?.revision ?? "",
    result.aggregate.run.revision,
    result.aggregate.dispatch.revision,
  ])}\n${formatCompactAggregateBody(result.aggregate, result.delivery)}`;

export const formatQuestionOpen = (result: CliQuestionOpenResult): string =>
  formatQuestionMutation(result);

const formatQuestionReply = (result: CliQuestionReplyResult): string =>
  formatQuestionMutation(result);

export const formatQuestionCancel = (result: CliQuestionCancelResult): string =>
  `${tab([
    result.command,
    result.receipt.commandId,
    result.aggregate.run.id,
    result.aggregate.run.revision,
    result.aggregate.dispatch.revision,
  ])}\n${formatCompactAggregateBody(result.aggregate)}`;

const formatDispatchSettle = (result: CliDispatchSettleResult): string =>
  `${tab([
    result.command,
    result.receipt.commandId,
    result.aggregate.run.id,
    result.aggregate.dispatch.state,
    result.aggregate.run.revision,
    result.aggregate.dispatch.revision,
  ])}\n${formatCompactAggregateBody(result.aggregate, result.delivery)}`;

const formatCompactOrchestration = (result: CliOrchestrationResult): string => {
  if (result.command === "run.inbox.ack") return formatInboxAck(result);
  if (result.command === "run.inbox.check") return formatInboxCheck(result);
  if (result.command === "run.task.list") return formatTaskList(result);
  if (result.command === "run.task.show") return formatTaskShow(result);
  if (result.command === "run.dispatch.show") return formatDispatchShow(result);
  if (result.command === "run.show") return formatRunShow(result);
  if (result.command === "run.create") return formatRunCreate(result);
  if (result.command === "run.question.open") return formatQuestionOpen(result);
  if (result.command === "run.question.reply") {
    return formatQuestionReply(result);
  }
  if (result.command === "run.question.cancel") {
    return formatQuestionCancel(result);
  }
  if (result.command === "run.dispatch.settle-terminal") {
    return formatDispatchSettle(result);
  }
  return formatRunList(result);
};

type CliExecutionResult = Extract<
  CliNodeSuccessResult,
  { readonly command: `execution.${string}` }
>;

const formatExecutionPlacement = (
  result: Extract<
    CliExecutionResult,
    {
      readonly command:
        "execution.placement.create" | "execution.placement.show";
    }
  >,
): string => {
  const placement = result.result.placement;
  return `${placement.id}\t${placement.kind}\t${placement.instanceId}\t${placement.revision}\t${placement.fencingEpoch}\n`;
};

const formatExecutionWorktree = (
  result: Extract<
    CliExecutionResult,
    {
      readonly command:
        | "execution.checkpoint.create"
        | "execution.checkpoint.show"
        | `execution.worktree.${string}`;
    }
  >,
): string => {
  switch (result.command) {
    case "execution.worktree.create":
    case "execution.worktree.import":
      return `${result.result.workspace.id}\t${result.result.operation.id}\t${result.result.operation.state}\n`;
    case "execution.worktree.status":
      return `${result.result.workspace.id}\t${result.result.latestOperation.id}\t${result.result.latestOperation.state}\n`;
    case "execution.worktree.reconcile":
    case "execution.worktree.remove.apply":
      return `${result.result.operation.id}\t${result.result.operation.state}\t${result.result.operation.cleanup}\n`;
    case "execution.worktree.remove.plan":
      return `${result.result.plan.id}\t${String(result.result.plan.eligible)}\t${String(result.result.plan.blockers.length)}\n`;
    case "execution.checkpoint.create":
      return `${result.result.operation.id}\t${result.result.operation.state}${result.result.checkpoint === undefined ? "" : `\t${result.result.checkpoint.id}`}\n`;
    case "execution.checkpoint.show":
      return `${result.result.checkpoint.id}\t${result.result.checkpoint.sourceRevision}\n`;
  }
};

const formatExecutionCatalog = (
  result: Extract<
    CliExecutionResult,
    { readonly command: "execution.catalog" }
  >,
): string => {
  const [provider] = result.result.providers;
  return `${provider.id}\t${provider.kind}\t${provider.binding}\t${provider.reason}\n`;
};

const formatExecutionRelocation = (
  result: Extract<
    CliExecutionResult,
    { readonly command: `execution.relocation.${string}` }
  >,
): string => {
  if (result.command === "execution.relocation.plan") {
    return `${result.result.plan.id}\t${String(result.result.plan.eligible)}\t${String(result.result.plan.blockers.length)}\n`;
  }
  if (result.command === "execution.relocation.show") {
    return `${result.result.operation.id}\t${result.result.operation.state}\n`;
  }
  return `${result.result.operation.id}\t${result.result.operation.state}\t${result.result.operation.cleanup}\n`;
};

const isRelocationResult = (
  result: CliExecutionResult,
): result is Extract<
  CliExecutionResult,
  { readonly command: `execution.relocation.${string}` }
> => result.command.startsWith("execution.relocation.");

const formatExecutionSuccess = (result: CliExecutionResult): string => {
  if (result.command === "execution.catalog") {
    return formatExecutionCatalog(result);
  }
  if (result.command === "execution.command.run") {
    const operation = result.result.operation;
    return `${operation.id}\t${operation.state}\t${operation.cleanup}\n`;
  }
  if (result.command === "execution.file.read") {
    const operation = result.result.operation;
    return `${operation.id}\t${operation.state}\n`;
  }
  if (
    result.command === "execution.placement.create" ||
    result.command === "execution.placement.show"
  ) {
    return formatExecutionPlacement(result);
  }
  if (isRelocationResult(result)) return formatExecutionRelocation(result);
  return formatExecutionWorktree(result);
};

const isExecutionResult = (
  result: CliNodeSuccessResult,
): result is CliExecutionResult => result.command.startsWith("execution.");

const formatProviderSuccess = (result: CliProviderResult): string =>
  formatRows(result.result.pools, (pool) =>
    tab([
      formatTerminalCell(pool.poolId),
      formatTerminalCell(pool.providerId),
      formatTerminalCell(pool.model),
      `${String(pool.availableCredentialCount)}/${String(pool.credentialCount)}`,
      pool.default ? "default" : "-",
    ]),
  );

const formatNodeSuccess = (result: CliNodeSuccessResult): string => {
  if (result.command === "monitor") return `${result.result.url}\n`;
  if (isExecutionResult(result)) return formatExecutionSuccess(result);
  if (isProjectResult(result)) return formatProjectSuccess(result);
  if (isProviderResult(result)) return formatProviderSuccess(result);
  if (isOrchestrationResult(result)) return formatCompactOrchestration(result);
  if (isSessionResult(result)) return formatSessionSuccess(result);
  if (isTerminalResult(result)) return formatTerminalSuccess(result);
  if (isTurnResult(result)) return formatTurnSuccess(result);
  if (isWorkspaceResult(result)) return formatWorkspaceSuccess(result);
  switch (result.command) {
    case "integration.apply":
    case "integration.plan":
    case "integration.remove":
    case "integration.status":
      return formatIntegration(result);
    case "context.show":
      return `${result.principal.kind}\t${result.principal.id}\t${result.actorId}\n`;
    case "receipt.list":
      return formatReceiptList(result);
    case "receipt.show":
      return `${result.result.receipt.receiptId}\t${result.result.receipt.state}\t${result.result.receipt.target.type}:${result.result.receipt.target.id}\n`;
  }
};

const isHumanStatusResult = (
  result: CliSuccessResult,
): result is CliStatusResult => result.command === "status" && "node" in result;

const formatHumanSuccess = (result: CliSuccessResult): string => {
  if (isPresentationResult(result)) return formatPresentationResult(result);
  if (isProjectMetadataResult(result))
    return formatProjectMetadataResult(result);
  if (isContainerResult(result)) return formatContainerResult(result);
  if (isHoldResult(result)) return formatHoldResult(result);
  if (isInteractionResult(result)) return formatInteractionResult(result);
  if (isConnectionResult(result)) return formatConnectionResult(result);
  if (isPortLeaseResult(result)) return formatPortLeaseResult(result);
  if (isApprovalResult(result)) return formatApprovalResult(result);
  if (isProjectGuardResult(result)) return formatProjectGuardResult(result);
  if (isRunLedgerResult(result)) return formatRunLedgerResult(result);
  if (isLoginListResult(result)) return formatLoginList(result);
  if (result.command === "help") return formatHumanHelp(result);
  if (result.command === "status") {
    if (!isHumanStatusResult(result)) {
      throw new Error("Compact status is JSON-only.");
    }
    return formatHumanStatus(result);
  }
  if (result.command === "version") return `${result.version}\n`;
  if (result.command === "login") {
    return `${result.providerId} stored in Maia auth.json\n`;
  }
  return formatNodeSuccess(result);
};

export const writeStatusResult = (
  node: LocalNodeStatusResult,
  context: OutputContext,
): void => {
  if (context.json) {
    writeSuccess(projectStatusResult(node), true, context.io);
    return;
  }
  writeSuccess({ command: "status", node }, false, context.io);
};

export const writeSuccess = (
  result: CliSuccessResult,
  json: boolean,
  io: CliIo,
): void => {
  if (json) {
    const output: CliSuccessOutput = { ok: true, result };
    io.stdout(`${JSON.stringify(output)}\n`);
    return;
  }
  io.stdout(formatHumanSuccess(result));
};

const writeError = (
  error: ProtocolError,
  recovery: CliMutationRecovery | undefined,
  context: OutputContext,
): void => {
  if (context.json) {
    const output: CliErrorOutput = {
      error,
      ok: false,
      ...(recovery === undefined ? {} : { recovery }),
    };
    context.io.stderr(`${JSON.stringify(output)}\n`);
    return;
  }
  const usage =
    error.code === "invalid_argument" ||
    error.code === "command_not_implemented"
      ? "Run 'maia --help' for usage.\n"
      : "";
  const recoveryHint =
    recovery === undefined
      ? ""
      : `Outcome unknown. Recover with:\n  maia receipt show ${recovery.commandId}\n`;
  context.io.stderr(`maia: ${error.message}\n${recoveryHint}${usage}`);
};

/**
 * `held` is the protocol's HOLD_ADMISSION_ERROR_CODE and the `guard_*`
 * codes its retryable SESSION_GUARD_ERROR_CODES; literals keep the SDK out
 * of startup. `guard_depth_exceeded` is absent and not retryable: a person
 * must raise the Project's depth guard, so it exits 70 like a conflict.
 */
const TEMPORARY_ERROR_CODES: ReadonlySet<string> = new Set([
  "guard_leases_per_session_exceeded",
  "guard_live_children_exceeded",
  "guard_messages_per_minute_exceeded",
  "held",
  "saturated",
]);

/** `role_denied`: a Session credential asked for an operation outside its role. */
const PERMISSION_ERROR_CODES: ReadonlySet<string> = new Set([
  "authentication_failed",
  "context_override_forbidden",
  "role_denied",
]);

export const reportError = (
  error: ProtocolError,
  context: ErrorContext,
): number => {
  writeError(error, context.recovery, context);
  if (
    error.code === "invalid_argument" ||
    error.code === "command_not_implemented"
  ) {
    return EXIT_USAGE;
  }
  if (
    error.code === "resource_not_found" ||
    error.code === "port_lease_not_found"
  )
    return EXIT_DATA_NOT_FOUND;
  if (PERMISSION_ERROR_CODES.has(error.code)) return EXIT_PERMISSION;
  if (
    error.code === "node_unavailable" ||
    error.code === "node_context_unavailable"
  ) {
    return EXIT_UNAVAILABLE;
  }
  if (error.code === "deadline_exceeded") return EXIT_DEADLINE;
  if (error.code === "outcome_unknown") return EXIT_OUTCOME_UNKNOWN;
  if (TEMPORARY_ERROR_CODES.has(error.code)) return EXIT_TEMPORARY;
  if (error.retryable) return EXIT_TEMPORARY;
  return EXIT_SOFTWARE;
};

export const writeNodeResult = <TValue>(
  result: CliNodeResult<TValue>,
  context: OutputContext,
  map: (value: TValue) => CliSuccessResult,
): number => {
  if (!result.ok) {
    return reportError(result.error, {
      ...context,
      ...(result.recovery === undefined ? {} : { recovery: result.recovery }),
    });
  }
  writeSuccess(map(result.value), context.json, context.io);
  return 0;
};

const projectInboxCheckItem = (
  delivery: OrchestrationInboxCheckResult["items"][number],
): CliInboxCheckItem => ({
  body: delivery.message.body,
  deliveryId: delivery.id,
  mailboxId: delivery.mailboxId,
  sequence: delivery.sequence,
  subject: delivery.message.subject,
  type: delivery.message.type,
});

type ProjectedWriter<TValue> = (
  result: CliNodeResult<TValue>,
  context: OutputContext,
) => number;

const projectedResultWriter =
  <TValue>(
    project: (value: TValue) => CliSuccessResult,
  ): ProjectedWriter<TValue> =>
  (result, context) =>
    writeNodeResult(result, context, project);

export const writeInboxAckResult: ProjectedWriter<
  Parameters<typeof projectInboxAckResult>[0]
> = projectedResultWriter(projectInboxAckResult);

export const writeInboxCheckResult = (
  result: CliNodeResult<OrchestrationInboxCheckResult>,
  context: OutputContext,
): number =>
  writeNodeResult(result, context, (value) => ({
    command: "run.inbox.check",
    count: value.items.length,
    items: value.items.map(projectInboxCheckItem),
    mailboxId: value.mailbox.id,
    mailboxRevision: value.mailbox.revision,
    owner: {
      id: value.mailbox.owner.id,
      kind: value.mailbox.owner.kind,
    },
    runId: value.mailbox.runId,
  }));

const projectTaskListItem = (
  task: OrchestrationTaskListResult["items"][number],
): CliTaskListItem => ({
  clientKey: task.clientKey,
  dependencyTaskIds: task.dependencyTaskIds,
  id: task.id,
  revision: task.revision,
  state: task.state,
});

export const writeRunListResult = (
  result: CliNodeResult<OrchestrationRunListResult>,
  context: OutputContext,
  workspaceId: string,
): number =>
  writeNodeResult(result, context, (value) =>
    projectRunListResult(value, workspaceId),
  );

export const writeTaskListResult = (
  result: CliNodeResult<OrchestrationTaskListResult>,
  context: OutputContext,
): number =>
  writeNodeResult(result, context, (value) => ({
    command: "run.task.list",
    count: value.items.length,
    items: value.items.map(projectTaskListItem),
    ...(value.nextCursor === undefined ? {} : { nextCursor: value.nextCursor }),
    runId: value.runId,
  }));

const projectTaskShowTask = (
  task: OrchestrationTaskShowResult["task"],
): CliTaskShowTask => ({
  clientKey: task.clientKey,
  dependencyTaskIds: task.dependencyTaskIds,
  id: task.id,
  objective: task.objective,
  revision: task.revision,
  runId: task.runId,
  state: task.state,
});

export const writeTaskShowResult = (
  result: CliNodeResult<OrchestrationTaskShowResult>,
  context: OutputContext,
): number =>
  writeNodeResult(result, context, (value) => ({
    command: "run.task.show",
    task: projectTaskShowTask(value.task),
  }));

export const writeDispatchShowResult = (
  result: CliNodeResult<OrchestrationDispatchShowResult>,
  context: OutputContext,
): number =>
  writeNodeResult(result, context, (value) => ({
    command: "run.dispatch.show",
    dispatch: projectDispatchShowDispatch(value.dispatch),
  }));

export const writeRunShowResult: ProjectedWriter<
  Parameters<typeof projectRunShowResult>[0]
> = projectedResultWriter(projectRunShowResult);

export const writeRunCreateResult: ProjectedWriter<
  Parameters<typeof projectRunCreateResult>[0]
> = projectedResultWriter(projectRunCreateResult);

export const writeQuestionOpenResult: ProjectedWriter<
  Parameters<typeof projectQuestionOpenResult>[0]
> = projectedResultWriter(projectQuestionOpenResult);

export const writeQuestionReplyResult: ProjectedWriter<
  Parameters<typeof projectQuestionReplyResult>[0]
> = projectedResultWriter(projectQuestionReplyResult);

export const writeQuestionCancelResult: ProjectedWriter<
  Parameters<typeof projectQuestionCancelResult>[0]
> = projectedResultWriter(projectQuestionCancelResult);

export const writeDispatchSettleResult: ProjectedWriter<
  Parameters<typeof projectDispatchSettleResult>[0]
> = projectedResultWriter(projectDispatchSettleResult);

export const writeCurrentContextResult = (
  result: CliNodeResult<InvocationContextShowResult>,
  context: OutputContext,
): number =>
  writeNodeResult(result, context, (value) => ({
    actorId: value.actorId,
    allowedActions: value.allowedActions,
    command: "context.show",
    contextRevision: value.contextRevision,
    ...(value.principal.kind === "session"
      ? {
          expiresAt: value.expiresAt,
          related: value.related,
        }
      : {}),
    principal: value.principal,
  }));

export const writeIntegrationApplyResult = (
  result: CliNodeResult<CliIntegrationApplyResult>,
  context: OutputContext,
): number =>
  writeNodeResult(result, context, (value) => ({
    command: "integration.apply",
    result: value,
  }));

export const writeIntegrationPlanResult = (
  result: CliNodeResult<CliIntegrationPlanResult>,
  context: OutputContext,
): number =>
  writeNodeResult(result, context, (value) => ({
    command: "integration.plan",
    result: value,
  }));

export const writeIntegrationRemoveResult = (
  result: CliNodeResult<CliIntegrationRemoveResult>,
  context: OutputContext,
): number =>
  writeNodeResult(result, context, (value) => ({
    command: "integration.remove",
    result: value,
  }));

export const writeIntegrationStatusResult = (
  result: CliNodeResult<CliIntegrationStatusResult>,
  context: OutputContext,
): number =>
  writeNodeResult(result, context, (value) => ({
    command: "integration.status",
    result: value,
  }));

/** A wait that ends before its turns settle exits as a deadline. */
export const writeTurnWaitResult = (
  result: CliNodeResult<TurnWaitResult>,
  context: OutputContext,
): number => {
  const exitCode = writeNodeResult(result, context, (value) => ({
    command: "turn.wait",
    result: value,
  }));
  return result.ok && !result.value.satisfied ? EXIT_DEADLINE : exitCode;
};
