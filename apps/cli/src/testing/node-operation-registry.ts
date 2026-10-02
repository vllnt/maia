import type {
  LocalNodeClient,
  localNodeRequestPayloadSchema,
  NodeApiObservationFrame,
  SessionAttachFrame,
} from "@maiaos/sdk";
import type * as SdkNodeEffect from "@maiaos/sdk/node/effect";
import type { VoiceOrchestratorClient } from "@maiaos/sdk/voice-orchestrator";

type LocalNodeProtocolMethod = ReturnType<
  typeof localNodeRequestPayloadSchema.parse
>["method"];
type LocalNodeSdkOperation =
  keyof LocalNodeClient | keyof VoiceOrchestratorClient;

const classifications = [
  "callable_foundation",
  "callable_source_candidate_release_disabled",
  "desktop_lifecycle_owner_only",
  "internal_test_only_source_candidate_release_disabled",
  "unavailable_protocol_only",
] as const;

export type CliNodeOperationClassification = (typeof classifications)[number];

type CallableNodeOperation = {
  readonly additionalUsageClassifications: readonly (
    "callable_foundation" | "callable_source_candidate_release_disabled"
  )[];
  readonly additionalUsages: readonly string[];
  readonly classification:
    "callable_foundation" | "callable_source_candidate_release_disabled";
  readonly method: LocalNodeProtocolMethod;
  readonly route: string;
  readonly sdkOperation: LocalNodeSdkOperation;
  readonly usage: string;
};

type NonCallableSdkOperation = {
  readonly classification:
    | "desktop_lifecycle_owner_only"
    | "internal_test_only_source_candidate_release_disabled";
  readonly method: LocalNodeProtocolMethod;
  readonly sdkOperation: LocalNodeSdkOperation;
};

type ProtocolOnlyOperation = {
  readonly classification: "unavailable_protocol_only";
  readonly method: LocalNodeProtocolMethod;
};

export type CliNodeOperationInventoryEntry =
  CallableNodeOperation | NonCallableSdkOperation | ProtocolOnlyOperation;

type CallableInventoryRow = readonly [
  classification: 0 | 1,
  method: LocalNodeProtocolMethod,
  sdkOperation: LocalNodeSdkOperation,
  usage: string,
  additionalUsage?: readonly string[] | string,
];
type NonCallableSdkInventoryRow = readonly [
  classification: 2 | 3,
  method: LocalNodeProtocolMethod,
  sdkOperation: LocalNodeSdkOperation,
];
type ProtocolOnlyInventoryRow = readonly [
  classification: 4,
  method: LocalNodeProtocolMethod,
];
type InventoryRow =
  CallableInventoryRow | NonCallableSdkInventoryRow | ProtocolOnlyInventoryRow;

const terminalFencedUsage = (prefix: string): string =>
  `${prefix} --controller-id <id> --controller-epoch <epoch> --controller-revision <revision> --controller-expires-at <timestamp> --terminal-generation <1..65535> --expected-revision <revision> [--command-id <id>]`;

const inventoryRows = [
  [0, "node.status", "status", "maia [--json] [--profile <name>] status"],
  [
    0,
    "monitor.bootstrap.create",
    "createMonitorBootstrap",
    "maia [--json] [--profile <name>] monitor",
  ],
  [
    1,
    "presentation.catalog.show",
    "showPresentationCatalog",
    "maia [--json] [--profile <name>] presentation catalog",
  ],
  [
    1,
    "presentation.workspace-directory.show",
    "showWorkspaceDirectory",
    "maia [--json] [--profile <name>] presentation directory --input-stdin",
  ],
  [
    1,
    "presentation.project-list.show",
    "showProjectList",
    "maia [--json] [--profile <name>] presentation projects --input-stdin",
  ],
  [
    1,
    "presentation.session-list.show",
    "showSessionList",
    "maia [--json] [--profile <name>] presentation sessions --input-stdin",
  ],
  [
    1,
    "container.list",
    "listContainers",
    "maia [--json] [--profile <name>] container list [--limit <1..100>] [--after <cursor>]",
  ],
  [
    1,
    "container.show",
    "showContainer",
    "maia [--json] [--profile <name>] container show <container-id> [--limit <1..100>] [--after <cursor>]",
  ],
  [
    1,
    "container.create.preview",
    "previewContainerCreate",
    "maia [--json] [--profile <name>] container create-preview --input-stdin",
  ],
  [
    1,
    "container.create.confirm",
    "confirmContainerCreate",
    "maia [--json] [--profile <name>] container create-confirm --input-stdin",
  ],
  [
    1,
    "container.rename.preview",
    "previewContainerRename",
    "maia [--json] [--profile <name>] container rename-preview --input-stdin",
  ],
  [
    1,
    "container.rename.confirm",
    "confirmContainerRename",
    "maia [--json] [--profile <name>] container rename-confirm --input-stdin",
  ],
  [
    1,
    "hold.list",
    "listHolds",
    "maia [--json] [--profile <name>] hold list [--state <active|released>] [--limit <1..100>] [--after <cursor>]",
  ],
  [
    1,
    "hold.place.preview",
    "previewHoldPlace",
    "maia [--json] [--profile <name>] hold place-preview --input-stdin",
  ],
  [
    1,
    "hold.place.confirm",
    "confirmHoldPlace",
    "maia [--json] [--profile <name>] hold place-confirm --input-stdin",
  ],
  [
    1,
    "hold.release.preview",
    "previewHoldRelease",
    "maia [--json] [--profile <name>] hold release-preview --input-stdin",
  ],
  [
    1,
    "hold.release.confirm",
    "confirmHoldRelease",
    "maia [--json] [--profile <name>] hold release-confirm --input-stdin",
  ],
  [
    1,
    "interaction.create",
    "createInteraction",
    "maia [--json] [--profile <name>] interaction create --input-stdin",
  ],
  [
    1,
    "interaction.list",
    "listInteractions",
    "maia [--json] [--profile <name>] interaction list <project-id> <session-id> [--status <pending|answered|cancelled|expired>] [--limit <1..100>] [--after <cursor>]",
  ],
  [
    1,
    "interaction.show",
    "showInteraction",
    "maia [--json] [--profile <name>] interaction show <interaction-id>",
  ],
  [
    1,
    "interaction.respond",
    "respondToInteraction",
    "maia [--json] [--profile <name>] interaction respond --input-stdin",
  ],
  [
    1,
    "interaction.cancel",
    "cancelInteraction",
    "maia [--json] [--profile <name>] interaction cancel --input-stdin",
  ],
  [
    1,
    "connection.create",
    "createConnection",
    "maia [--json] [--profile <name>] connection create --name <name> --executor <codex-cli|claude-code> --root <maia-managed|system-default> [--max-sessions <1..16>] [--command-id <id>]",
  ],
  [
    1,
    "connection.list",
    "listConnections",
    "maia [--json] [--profile <name>] connection list [--limit <1..100>] [--after <cursor>]",
  ],
  [
    1,
    "connection.show",
    "showConnection",
    "maia [--json] [--profile <name>] connection show <connection-id>",
    "maia [--json] [--profile <name>] connection login <connection-id> [--device-code]",
  ],
  [
    1,
    "connection.state.set",
    "setConnectionState",
    "maia [--json] [--profile <name>] connection enable <connection-id> --expected-revision <revision> [--command-id <id>]",
    "maia [--json] [--profile <name>] connection disable <connection-id> --expected-revision <revision> [--command-id <id>]",
  ],
  [
    1,
    "connection.capacity.set",
    "setConnectionCapacity",
    "maia [--json] [--profile <name>] connection limit <connection-id> --max-sessions <1..16> --expected-revision <revision> [--command-id <id>]",
  ],
  [
    1,
    "connection.usage.show",
    "showConnectionUsage",
    "maia [--json] [--profile <name>] connection usage <connection-id> [--refresh]",
  ],
  [
    1,
    "connection.gateway.create",
    "createGatewayConnection",
    "maia [--json] [--profile <name>] login gateway --name <name> --base-url <url> --api-key-stdin [--max-sessions <1..16>] [--command-id <id>]",
  ],
  [
    1,
    "connection.models.list",
    "listConnectionModels",
    "maia [--json] [--profile <name>] connection models <connection-id>",
  ],
  [
    1,
    "connection.login.start",
    "startConnectionLogin",
    "maia [--json] [--profile <name>] connection signin <connection-id> [--device-code] [--command-id <id>]",
  ],
  [
    1,
    "connection.detect",
    "detectConnections",
    "maia [--json] [--profile <name>] connection detect",
  ],
  [
    1,
    "connection.system.preview",
    "previewSystemConnections",
    "maia [--json] [--profile <name>] setup [--max-sessions <1..16>] [--yes] [--command-id <id>]",
  ],
  [
    1,
    "connection.system.confirm",
    "confirmSystemConnections",
    "maia [--json] [--profile <name>] setup [--max-sessions <1..16>] [--yes] [--command-id <id>]",
  ],
  [
    1,
    "approval.list",
    "listApprovals",
    "maia [--json] [--profile <name>] approvals list [--session <session-id>] [--all] [--limit <1..50>]",
  ],
  [
    1,
    "approval.show",
    "showApproval",
    "maia [--json] [--profile <name>] approvals show <approval-id>",
  ],
  [
    1,
    "approval.respond",
    "respondToApproval",
    "maia [--json] [--profile <name>] approve <approval-id> [--for-session] [--command-id <id>]",
    [
      "maia [--json] [--profile <name>] deny <approval-id> [--reason <text>] [--command-id <id>]",
      "maia [--json] [--profile <name>] answer <approval-id> (--text <answer> | --option <option-id>) [--command-id <id>]",
    ],
  ],
  [
    1,
    "port.lease.acquire",
    "acquirePortLease",
    "maia [--json] [--profile <name>] port lease --purpose <label> [--session <session-id>] [--count <1..8>] [--preferred <port>] [--command-id <id>]",
  ],
  [
    1,
    "port.lease.renew",
    "renewPortLease",
    "maia [--json] [--profile <name>] port renew <lease-id> --expected-revision <revision> [--command-id <id>]",
  ],
  [
    1,
    "port.lease.release",
    "releasePortLease",
    "maia [--json] [--profile <name>] port release <lease-id> [--command-id <id>]",
  ],
  [
    1,
    "port.lease.list",
    "listPortLeases",
    "maia [--json] [--profile <name>] port list [--session <session-id>] [--limit <1..100>] [--after <cursor>]",
  ],
  [
    1,
    "integration.plan.codex",
    "planCodexIntegration",
    "maia [--json] [--profile <name>] integration codex plan",
  ],
  [
    1,
    "integration.status.codex",
    "statusCodexIntegration",
    "maia [--json] [--profile <name>] integration codex status",
  ],
  [
    1,
    "integration.apply.codex",
    "applyCodexIntegration",
    "maia [--json] [--profile <name>] integration codex apply <plan-id> [--command-id <id>]",
  ],
  [
    1,
    "integration.remove.codex",
    "removeCodexIntegration",
    "maia [--json] [--profile <name>] integration codex remove [--command-id <id>]",
  ],
  [
    1,
    "integration.plan.claude-code",
    "planClaudeCodeIntegration",
    "maia [--json] [--profile <name>] integration claude-code plan",
  ],
  [
    1,
    "integration.status.claude-code",
    "statusClaudeCodeIntegration",
    "maia [--json] [--profile <name>] integration claude-code status",
  ],
  [
    1,
    "integration.apply.claude-code",
    "applyClaudeCodeIntegration",
    "maia [--json] [--profile <name>] integration claude-code apply <plan-id> [--command-id <id>]",
  ],
  [
    1,
    "integration.remove.claude-code",
    "removeClaudeCodeIntegration",
    "maia [--json] [--profile <name>] integration claude-code remove [--command-id <id>]",
  ],
  [
    1,
    "context.show",
    "showCurrentContext",
    "maia [--json] [--profile <name>] context show [--attached]",
  ],
  [
    1,
    "execution.catalog.get",
    "readExecutionCatalog",
    "maia [--json] [--profile <name>] execution catalog",
  ],
  [
    1,
    "execution.command.run",
    "runExecutionCommand",
    "maia [--json] [--profile <name>] execution command run <instance-id> --expected-revision <revision> [--command-id <id>] -- <absolute-executable> [arguments...]",
  ],
  [
    1,
    "execution.file.read",
    "readExecutionFile",
    "maia [--json] [--profile <name>] execution file read <instance-id> <relative-path> --expected-revision <revision> [--command-id <id>]",
  ],
  [
    1,
    "execution.checkpoint.create",
    "createExecutionCheckpoint",
    "maia [--json] [--profile <name>] execution checkpoint create <instance-id> --expected-instance-revision <revision> [--command-id <id>]",
  ],
  [
    1,
    "execution.checkpoint.show",
    "showExecutionCheckpoint",
    "maia [--json] [--profile <name>] execution checkpoint show <checkpoint-id>",
  ],
  [
    1,
    "execution.worktree.create",
    "createExecutionWorktree",
    "maia [--json] [--profile <name>] execution worktree create <project-id> <repository-id> <base-revision> --expected-project-revision <revision> [--command-id <id>]",
  ],
  [
    1,
    "execution.worktree.import",
    "importExecutionWorktree",
    "maia [--json] [--profile <name>] execution worktree import <project-id> <repository-id> <root-path> --expected-project-revision <revision> [--command-id <id>]",
  ],
  [
    1,
    "execution.worktree.status",
    "showExecutionWorktreeStatus",
    "maia [--json] [--profile <name>] execution worktree status <workspace-id>",
  ],
  [
    1,
    "execution.worktree.reconcile",
    "reconcileExecutionWorktree",
    "maia [--json] [--profile <name>] execution worktree reconcile <operation-id> --expected-operation-revision <revision> [--command-id <id>]",
  ],
  [
    1,
    "execution.worktree.remove.plan",
    "planExecutionWorktreeRemove",
    "maia [--json] [--profile <name>] execution worktree remove plan <workspace-id>",
  ],
  [
    1,
    "execution.worktree.remove.apply",
    "removeExecutionWorktree",
    "maia [--json] [--profile <name>] execution worktree remove apply <workspace-id> <plan-id> --plan-digest <digest> --expected-workspace-revision <revision> [--command-id <id>]",
  ],
  [
    1,
    "execution.placement.create",
    "createExecutionPlacement",
    "maia [--json] [--profile <name>] execution placement create session <session-id> <instance-id> --expected-session-revision <revision> --expected-workspace-revision <revision> --expected-instance-revision <revision> [--command-id <id>]",
    "maia [--json] [--profile <name>] execution placement create attempt <run-id> <task-id> <attempt-id> <instance-id> --expected-attempt-revision <revision> --expected-workspace-revision <revision> --expected-instance-revision <revision> [--command-id <id>]",
  ],
  [
    1,
    "execution.placement.show",
    "showExecutionPlacement",
    "maia [--json] [--profile <name>] execution placement show session <session-id>",
    "maia [--json] [--profile <name>] execution placement show attempt <attempt-id>",
  ],
  [
    1,
    "node.remote.install.preview",
    "previewRemoteNodeInstall",
    "maia [--json] [--profile <name>] node add <host> --release <maia-node.release.json> --node-runtime <node> [--name <name>] [--root <dir>] [--profile <name>] [--keep <2..8>] [--codex-bin <path>] [--claude-bin <path>] [--yes] [--command-id <id>]",
  ],
  [
    1,
    "node.remote.install.confirm",
    "confirmRemoteNodeInstall",
    "maia [--json] [--profile <name>] node add <host> --release <maia-node.release.json> --node-runtime <node> [--name <name>] [--root <dir>] [--profile <name>] [--keep <2..8>] [--codex-bin <path>] [--claude-bin <path>] [--yes] [--command-id <id>]",
  ],
  [
    1,
    "node.remote.list",
    "listRemoteNodes",
    "maia [--json] [--profile <name>] node list [--all]",
  ],
  [
    1,
    "node.remote.remove.preview",
    "previewRemoteNodeRemove",
    "maia [--json] [--profile <name>] node remove <name> [--purge] [--yes] [--command-id <id>]",
  ],
  [
    1,
    "node.remote.remove.confirm",
    "confirmRemoteNodeRemove",
    "maia [--json] [--profile <name>] node remove <name> [--purge] [--yes] [--command-id <id>]",
  ],
  [2, "node.shutdown", "shutdown"],
  [
    0,
    "project.register",
    "registerProject",
    "maia [--json] [--profile <name>] project add <repository> [--name <name>] [--command-id <id>]",
  ],
  [
    1,
    "project.create.preview",
    "previewProjectCreate",
    "maia [--json] [--profile <name>] project create-preview --input-stdin",
  ],
  [
    1,
    "project.create.confirm",
    "confirmProjectCreate",
    "maia [--json] [--profile <name>] project create-confirm --input-stdin",
  ],
  [
    1,
    "project.rename.preview",
    "previewProjectRename",
    "maia [--json] [--profile <name>] project rename-preview --input-stdin",
  ],
  [
    1,
    "project.rename.confirm",
    "confirmProjectRename",
    "maia [--json] [--profile <name>] project rename-confirm --input-stdin",
  ],
  [
    1,
    "project.guard.show",
    "showProjectGuard",
    "maia [--json] [--profile <name>] project guard show <project-id>",
  ],
  [
    1,
    "project.guard.preview",
    "previewProjectGuard",
    "maia [--json] [--profile <name>] project guard preview <project-id> --expected-revision <revision> --max-depth <1..4> --max-live-children <1..64> --max-messages-per-minute <1..600> --max-leases-per-session <1..64> [--command-id <id>]",
  ],
  [
    1,
    "project.guard.confirm",
    "confirmProjectGuard",
    "maia [--json] [--profile <name>] project guard confirm --input-stdin",
  ],
  [
    0,
    "project.list",
    "listProjects",
    "maia [--json] [--profile <name>] project list [--limit <1..100>] [--after <cursor>]",
  ],
  [
    0,
    "project.show",
    "showProject",
    "maia [--json] [--profile <name>] project show <project-id>",
  ],
  [
    0,
    "project.context.record",
    "recordProjectContext",
    "maia [--json] [--profile <name>] project context record <project-id> --body-stdin [--command-id <id>]",
  ],
  [
    0,
    "project.context.list",
    "listProjectContext",
    "maia [--json] [--profile <name>] project context list <project-id> [--limit <1..100>] [--after <cursor>]",
  ],
  [
    0,
    "project.context.show",
    "showProjectContext",
    "maia [--json] [--profile <name>] project context show <note-id>",
  ],
  [
    1,
    "provider.pool.list",
    "listProviderPools",
    "maia [--json] [--profile <name>] provider list",
  ],
  [
    0,
    "receipt.list",
    "listReceipts",
    "maia [--json] [--profile <name>] receipt list [--limit <1..32>] [--after <cursor>] [--actor <actor-id>] [--method <method>] [--since <recorded-at>] [--until <recorded-at>]",
  ],
  [
    0,
    "receipt.get",
    "getReceipt",
    "maia [--json] [--profile <name>] receipt show <command-id>",
  ],
  [
    1,
    "run.create",
    "createOrchestrationRun",
    "maia [--json] [--profile <name>] run create <workspace-id> <terminal-id> --graph-stdin [--command-id <id>]",
  ],
  [
    1,
    "run.list",
    "listOrchestrationRuns",
    "maia [--json] [--profile <name>] run list --workspace <workspace-id> [--limit <1..100>] [--after <cursor>]",
  ],
  [
    1,
    "run.show",
    "showOrchestrationRun",
    "maia [--json] [--profile <name>] run show <run-id>",
  ],
  [
    1,
    "run.task.list",
    "listOrchestrationTasks",
    "maia [--json] [--profile <name>] run task list <run-id> [--limit <1..32>] [--after <cursor>]",
  ],
  [
    1,
    "run.task.show",
    "showOrchestrationTask",
    "maia [--json] [--profile <name>] run task show <run-id> <task-id>",
  ],
  [
    1,
    "run.inbox.check",
    "checkOrchestrationInbox",
    "maia [--json] [--profile <name>] run inbox check <run-id> --owner <run|dispatch> --owner-id <id> --coordinator-epoch 1 [--limit <1..16>]",
  ],
  [
    1,
    "run.inbox.ack",
    "acknowledgeOrchestrationDelivery",
    "maia [--json] [--profile <name>] run inbox ack <run-id> --owner <run|dispatch> --owner-id <id> --delivery-id <id> --expected-mailbox-revision <revision> --coordinator-epoch 1 [--command-id <id>]",
  ],
  [
    1,
    "run.question.open",
    "openOrchestrationQuestion",
    "maia [--json] [--profile <name>] run question open <run-id> <dispatch-id> --subject <text> --body-stdin --expected-run-revision <revision> --expected-dispatch-revision <revision> --coordinator-epoch 1 [--command-id <id>]",
  ],
  [
    1,
    "run.question.reply",
    "replyOrchestrationQuestion",
    "maia [--json] [--profile <name>] run question reply <run-id> <dispatch-id> <question-id> --answer-stdin --expected-run-revision <revision> --expected-dispatch-revision <revision> --expected-question-revision <revision> --coordinator-epoch 1 [--command-id <id>]",
  ],
  [
    1,
    "run.question.cancel",
    "cancelOrchestrationQuestion",
    "maia [--json] [--profile <name>] run question cancel <run-id> <dispatch-id> <question-id> --expected-run-revision <revision> --expected-dispatch-revision <revision> --expected-question-revision <revision> --coordinator-epoch 1 [--command-id <id>]",
  ],
  [
    1,
    "run.dispatch.show",
    "showOrchestrationDispatch",
    "maia [--json] [--profile <name>] run dispatch show <run-id>",
  ],
  [
    1,
    "run.dispatch.settle-terminal",
    "settleOrchestrationDispatchTerminal",
    "maia [--json] [--profile <name>] run dispatch settle-terminal <run-id> <dispatch-id> --expected-run-revision <revision> --expected-dispatch-revision <revision> --coordinator-epoch 1 [--command-id <id>]",
  ],
  [
    1,
    "run.ledger.create",
    "createRunLedger",
    "maia [--json] [--profile <name>] run ledger create <workspace-id> --graph-stdin [--command-id <id>]",
  ],
  [
    1,
    "run.ledger.list",
    "listRunLedgers",
    "maia [--json] [--profile <name>] run ledger list --workspace <workspace-id> [--limit <1..100>] [--after <cursor>]",
  ],
  [
    1,
    "run.ledger.task.list",
    "listRunLedgerTasks",
    "maia [--json] [--profile <name>] run ledger task list <run-id> [--ready]",
  ],
  [
    1,
    "run.ledger.task.show",
    "showRunLedgerTask",
    "maia [--json] [--profile <name>] run ledger task show <run-id> <task-id>",
  ],
  [
    1,
    "run.ledger.task.dispatch",
    "dispatchRunLedgerTask",
    "maia [--json] [--profile <name>] run ledger task dispatch <run-id> <task-id> --session <session-id> --expected-task-revision <revision> --expected-session-revision <revision> [--command-id <id>]",
  ],
  [
    1,
    "run.ledger.task.settle",
    "settleRunLedgerTask",
    "maia [--json] [--profile <name>] run ledger task settle <run-id> <task-id> --session <session-id> --outcome <succeeded|failed> --expected-task-revision <revision> --evidence-stdin [--turn <turn-id>] [--command-id <id>]",
  ],
  [3, "integration.plan.pi-rpc", "planPiRpcIntegration"],
  [3, "integration.apply.pi-rpc", "applyPiRpcIntegration"],
  [3, "integration.status.pi-rpc", "statusPiRpcIntegration"],
  [3, "integration.remove.pi-rpc", "removePiRpcIntegration"],
  [3, "harness.installed.list", "listInstalledHarnesses"],
  [3, "runtime.probe", "probeRuntime"],
  [3, "session.spawn", "spawnSession"],
  [
    1,
    "session.archive",
    "archiveSession",
    "maia [--json] [--profile <name>] session archive <session-id> --expected-revision <revision> [--command-id <id>]",
  ],
  [
    0,
    "session.create",
    "createSession",
    "maia [--json] [--profile <name>] session create (<workspace-id> | --workspace <workspace-id> | --project <project-id>) [--command-id <id>] [--role <worker|orchestrator>] [--connection <connection-id> [--executor <codex-cli|claude-code>] [--model <id>] | --executor <codex-cli|claude-code> | --agent-definition <key> --agent-definition-version <version> --agent-definition-digest <sha256>] [--base <branch-tag-or-commit>] [--message <text> | --prompt-stdin | --from-file <path>]",
  ],
  [
    1,
    "session.diff",
    "diffSession",
    "maia [--json] [--profile <name>] session diff <session-id> [--stat]",
  ],
  [
    0,
    "session.events.list",
    "listSessionEvents",
    "maia [--json] [--profile <name>] session events <session-id> [--limit <1..32>] [--after <session-cursor>]",
  ],
  [
    1,
    "session.inbox.ack",
    "acknowledgeSessionDelivery",
    "maia [--json] [--profile <name>] session inbox ack <delivery-id> --attached --expected-mailbox-revision <revision> [--command-id <id>]",
  ],
  [
    1,
    "session.agent-permission.preview",
    "previewAgentPermission",
    "maia [--json] [--profile <name>] session agent-permission preview --input-stdin",
  ],
  [
    1,
    "session.agent-permission.confirm",
    "confirmAgentPermission",
    "maia [--json] [--profile <name>] session agent-permission confirm --input-stdin",
  ],
  [
    1,
    "session.inbox.check",
    "checkSessionInbox",
    "maia [--json] [--profile <name>] session inbox check --attached [--limit <1..16>]",
  ],
  [
    0,
    "session.list",
    "listSessions",
    "maia [--json] [--profile <name>] session list (--project <project-id> | --all) [--state <state>[,<state>...]] [--attention] [--limit <1..100>] [--after <cursor>]",
  ],
  [
    1,
    "session.message.send",
    "sendSessionMessage",
    "maia [--json] [--profile <name>] session message send <recipient-session-id> --attached --subject <text> --body-stdin [--command-id <id>]",
  ],
  [
    0,
    "session.observe",
    "observeSessions",
    "maia [--json] [--profile <name>] session observe [<session-id>...] [--stall-after <10..86400 seconds>]",
  ],
  [
    1,
    "session.resume",
    "resumeSession",
    "maia [--json] [--profile <name>] session resume <session-id> --expected-revision <revision> [--command-id <id>]",
  ],
  [
    0,
    "session.show",
    "showSession",
    "maia [--json] [--profile <name>] session show <session-id>",
  ],
  [
    1,
    "session.start",
    "startSession",
    "maia [--json] [--profile <name>] session start <session-id> --expected-revision <revision> [--command-id <id>] [--wait]",
  ],
  [
    1,
    "session.stop",
    "stopSession",
    "maia [--json] [--profile <name>] session stop <session-id> --expected-revision <revision> [--command-id <id>]",
  ],
  [
    1,
    "execution.relocation.plan",
    "planExecutionRelocation",
    "maia [--json] [--profile <name>] session relocate plan <session-id> --expected-session-revision <revision> --expected-placement-revision <revision> --expected-epoch <epoch>",
  ],
  [
    1,
    "execution.relocation.apply",
    "applyExecutionRelocation",
    "maia [--json] [--profile <name>] session relocate apply <session-id> <plan-id> --plan-digest <digest> --expected-session-revision <revision> --expected-placement-revision <revision> --expected-epoch <epoch> [--command-id <id>]",
  ],
  [
    1,
    "execution.relocation.show",
    "showExecutionRelocation",
    "maia [--json] [--profile <name>] session relocate show <relocation-id>",
  ],
  [
    1,
    "execution.relocation.reconcile",
    "reconcileExecutionRelocation",
    "maia [--json] [--profile <name>] session relocate reconcile <relocation-id> --expected-operation-revision <revision> [--command-id <id>]",
  ],
  [
    1,
    "terminal.create",
    "createTerminal",
    "maia [--json] [--profile <name>] terminal create <workspace-id> [--interactive --columns <2..500> --rows <2..300>] [--command-id <id>]",
  ],
  [
    1,
    "terminal.controller.request",
    "requestTerminalController",
    "maia [--json] [--profile <name>] terminal controller request <terminal-id> --terminal-generation <1..65535> --lease-ms <1000..30000> [--command-id <id>]",
  ],
  [
    1,
    "terminal.controller.request.show",
    "showTerminalControllerRequest",
    "maia [--json] [--profile <name>] terminal controller request show <terminal-id> <controller-request-id> --terminal-generation <1..65535>",
  ],
  [
    1,
    "terminal.controller.acquire",
    "acquireTerminalController",
    "maia [--json] [--profile <name>] terminal controller acquire <terminal-id> <controller-request-id> --terminal-generation <1..65535> --expected-revision <revision> [--command-id <id>]",
  ],
  [
    1,
    "terminal.controller.release",
    "releaseTerminalController",
    terminalFencedUsage(
      "maia [--json] [--profile <name>] terminal controller release <terminal-id>",
    ),
  ],
  [4, "terminal.controller.renew"],
  [
    1,
    "terminal.events.list",
    "listTerminalEvents",
    "maia [--json] [--profile <name>] terminal events <terminal-id> [--limit <1..32>] [--after <terminal-cursor>]",
  ],
  [
    1,
    "terminal.input.write",
    "writeTerminalInput",
    terminalFencedUsage(
      "maia [--json] [--profile <name>] terminal input write <terminal-id> --input-stdin --input-id <id> --input-sequence <1..2147483647>",
    ),
  ],
  [
    1,
    "terminal.list",
    "listTerminals",
    "maia [--json] [--profile <name>] terminal list --workspace <workspace-id> [--limit <1..100>] [--after <cursor>]",
  ],
  [4, "terminal.mutation.reconcile"],
  [4, "terminal.observer.attach"],
  [4, "terminal.observer.check"],
  [4, "terminal.observer.detach"],
  [4, "terminal.observer.resync"],
  [
    1,
    "terminal.read",
    "readTerminal",
    "maia [--json] [--profile <name>] terminal read <terminal-id> [--limit <1..8>] [--after <chunk-cursor>]",
  ],
  [
    1,
    "terminal.session.resize",
    "resizeTerminal",
    terminalFencedUsage(
      "maia [--json] [--profile <name>] terminal resize <terminal-id> --columns <2..500> --rows <2..300>",
    ),
  ],
  [
    1,
    "terminal.show",
    "showTerminal",
    "maia [--json] [--profile <name>] terminal show <terminal-id>",
  ],
  [
    1,
    "terminal.session.signal",
    "signalTerminal",
    terminalFencedUsage(
      "maia [--json] [--profile <name>] terminal signal <terminal-id> --signal <hangup|interrupt|terminate>",
    ),
  ],
  [
    1,
    "terminal.session.close",
    "closeTerminal",
    terminalFencedUsage(
      "maia [--json] [--profile <name>] terminal close <terminal-id>",
    ),
  ],
  [4, "terminal.session.delete"],
  [4, "terminal.session.restart"],
  [
    1,
    "turn.interrupt",
    "interruptTurn",
    "maia [--json] [--profile <name>] turn interrupt <turn-id> --expected-revision <revision> [--command-id <id>]",
  ],
  [
    1,
    "turn.send",
    "sendTurn",
    "maia [--json] [--profile <name>] turn send <session-id> --prompt-stdin --expected-revision <revision> [--command-id <id>]",
  ],
  [
    1,
    "turn.show",
    "showTurn",
    "maia [--json] [--profile <name>] turn show <turn-id> [--include-content]",
  ],
  [
    1,
    "turn.wait",
    "waitTurns",
    "maia [--json] [--profile <name>] turn wait <turn-id>... [--any] [--timeout <1..86400 seconds>]",
  ],
  [3, "voice.orchestrator.context.show", "showVoiceOrchestratorContext"],
  [3, "voice.orchestrator.tool.call", "callVoiceOrchestratorTool"],
  [3, "voice.managed-turn.preview", "previewVoiceManagedTurn"],
  [3, "voice.managed-turn.confirm", "confirmVoiceManagedTurn"],
  [3, "voice.pi.relay", "relayVoiceToPi"],
  [3, "voice.pi.relay.preview", "previewVoiceToPi"],
  [3, "voice.pi.relay.reconcile", "reconcileVoiceToPi"],
  [
    1,
    "workspace.context.show",
    "showWorkspaceContext",
    "maia [--json] [--profile <name>] workspace context show",
  ],
  [
    0,
    "workspace.list",
    "listWorkspaces",
    "maia [--json] [--profile <name>] workspace list --project <project-id> [--limit <1..100>] [--after <cursor>]",
  ],
  [
    1,
    "workspace.membership.attach",
    "attachWorkspaceMembership",
    "maia [--json] [--profile <name>] workspace membership attach <workspace-id> <project-id> <repository-id> --expected-workspace-revision <revision> --expected-context-revision <revision> [--command-id <id>]",
  ],
  [
    1,
    "workspace.select",
    "selectWorkspace",
    "maia [--json] [--profile <name>] workspace select <workspace-id> <project-id> <repository-id> --expected-active-workspace-id <workspace-id> --expected-active-context-revision <revision> --expected-workspace-revision <revision> --expected-context-revision <revision> [--command-id <id>]",
  ],
  [
    1,
    "workspace.execution.show",
    "showWorkspaceExecution",
    "maia [--json] [--profile <name>] workspace execution show <workspace-id>",
  ],
  [
    1,
    "workspace.execution.configure",
    "configureWorkspaceExecution",
    "maia [--json] [--profile <name>] workspace execution set <workspace-id> (--profile <profile-id> | --policy <policy-id>) --expected-revision <revision> [--command-id <id>]",
    "maia [--json] [--profile <name>] workspace execution clear <workspace-id> --expected-revision <revision> [--command-id <id>]",
  ],
  [
    0,
    "workspace.show",
    "showWorkspace",
    "maia [--json] [--profile <name>] workspace show <workspace-id>",
  ],
  [
    0,
    "workspace.repository.attach",
    "attachWorkspaceRepository",
    "maia [--json] [--profile <name>] workspace repo add <workspace-id> <repository> --expected-revision <revision> [--name <name>] [--command-id <id>]",
  ],
  [
    1,
    "discovery.sessions.list",
    "listDiscoveredSessions",
    "maia [--json] [--profile <name>] import scan [--source claude,codex] [--since <days>d] [--root <path>] [--include-content] [--limit <1..100>] [--cursor <cursor>]",
  ],
  [
    1,
    "session.adopt.preview",
    "previewSessionAdopt",
    "maia [--json] [--profile <name>] session adopt <claude|codex>:<native-id> --workspace <workspace-id> [--attest-ended] [--command-id <id>]",
  ],
  [
    1,
    "session.adopt.confirm",
    "confirmSessionAdopt",
    "maia [--json] [--profile <name>] session adopt-confirm <adopt-preview-id>",
  ],
  [
    1,
    "session.history.read",
    "readSessionHistory",
    "maia [--json] [--profile <name>] session history <session-id|claude:<id>|codex:<id>> [--offset <n>] [--limit <1..50>]",
  ],
] as const satisfies readonly InventoryRow[];

type RegisteredProtocolMethod = (typeof inventoryRows)[number][1];
type RegisteredSdkOperation<TEntry> = TEntry extends readonly [
  0 | 1 | 2 | 3,
  LocalNodeProtocolMethod,
  infer TOperation,
  ...(readonly unknown[]),
]
  ? TOperation
  : never;

const protocolInventoryIsExhaustive: Exclude<
  LocalNodeProtocolMethod,
  RegisteredProtocolMethod
> extends never
  ? true
  : false = true;

const sdkInventoryIsExhaustive: Exclude<
  LocalNodeSdkOperation,
  RegisteredSdkOperation<(typeof inventoryRows)[number]>
> extends never
  ? true
  : false = true;

const routeFromUsage = (usage: string): string => {
  const tokens = usage
    .slice("maia [--json] [--profile <name>] ".length)
    .split(" ");
  const boundary = tokens.findIndex(
    (token) =>
      token.startsWith("<") || token.startsWith("[") || token.startsWith("--"),
  );
  return tokens.slice(0, boundary === -1 ? tokens.length : boundary).join(" ");
};

export const CLI_NODE_OPERATION_INVENTORY: readonly CliNodeOperationInventoryEntry[] =
  protocolInventoryIsExhaustive && sdkInventoryIsExhaustive
    ? inventoryRows.map((row): CliNodeOperationInventoryEntry => {
        if (row.length === 2) {
          return { classification: classifications[row[0]], method: row[1] };
        }
        if (row.length === 3) {
          return {
            classification: classifications[row[0]],
            method: row[1],
            sdkOperation: row[2],
          };
        }
        const additional = row[4] === undefined ? [] : [row[4]].flat();
        return {
          additionalUsageClassifications: additional.map(
            () => classifications[row[0]],
          ),
          additionalUsages: additional,
          classification: classifications[row[0]],
          method: row[1],
          route: routeFromUsage(row[3]),
          sdkOperation: row[2],
          usage: row[3],
        };
      })
    : [];

type StreamInventoryRow = readonly [
  operationId:
    NodeApiObservationFrame["operationId"] | SessionAttachFrame["operationId"],
  sdkStream: keyof typeof SdkNodeEffect,
  usage: string,
];

/**
 * CLI commands of Node stream operations: the WebSocket operation they attach
 * to and the SDK Effect stream they read.
 */
const streamInventoryRows = [
  [
    "session.attach",
    "attachSessionEffect",
    "maia [--json] [--profile <name>] session attach <session-id> [--after <epoch>:<sequence>] [--no-follow]",
  ],
] as const satisfies readonly StreamInventoryRow[];

export const CLI_NODE_STREAM_INVENTORY: readonly {
  readonly classification: "callable_source_candidate_release_disabled";
  readonly operationId: StreamInventoryRow[0];
  readonly sdkStream: StreamInventoryRow[1];
  readonly usage: string;
}[] = streamInventoryRows.map(([operationId, sdkStream, usage]) => ({
  classification: "callable_source_candidate_release_disabled" as const,
  operationId,
  sdkStream,
  usage,
}));

/** Each usage once: `node add` fronts both the install preview and its confirmation. */
export const CLI_NODE_OPERATION_USAGE = [
  ...new Set(
    CLI_NODE_OPERATION_INVENTORY.flatMap((entry) =>
      "usage" in entry ? [entry.usage, ...entry.additionalUsages] : [],
    ),
  ),
  ...CLI_NODE_STREAM_INVENTORY.map((entry) => entry.usage),
];
