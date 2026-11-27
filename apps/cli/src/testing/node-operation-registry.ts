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

/** An operation the CLI calls: its command lives in the command tree. */
type SdkOperation = {
  readonly classification: Exclude<
    CliNodeOperationClassification,
    "unavailable_protocol_only"
  >;
  readonly method: LocalNodeProtocolMethod;
  readonly sdkOperation: LocalNodeSdkOperation;
};

type ProtocolOnlyOperation = {
  readonly classification: "unavailable_protocol_only";
  readonly method: LocalNodeProtocolMethod;
};

export type CliNodeOperationInventoryEntry =
  ProtocolOnlyOperation | SdkOperation;

/**
 * Every protocol method once: 0 and 1 are CLI-callable (implemented and
 * release-disabled candidate, matching the leaf's availability in the
 * command tree), 2 and 3 have an SDK operation but no command, 4 has a
 * protocol entry alone. A row with no command ends with the reason it has
 * none: `scripts/quality/registry-parity.mjs` fails on a method with neither a
 * command usage nor a reason, and on a reason beside a command usage.
 */
type SdkInventoryRow = readonly [
  classification: 0 | 1,
  method: LocalNodeProtocolMethod,
  sdkOperation: LocalNodeSdkOperation,
];
type SdkExemptInventoryRow = readonly [
  classification: 2 | 3,
  method: LocalNodeProtocolMethod,
  sdkOperation: LocalNodeSdkOperation,
  reason: string,
];
type ProtocolOnlyInventoryRow = readonly [
  classification: 4,
  method: LocalNodeProtocolMethod,
  reason: string,
];
type InventoryRow =
  ProtocolOnlyInventoryRow | SdkExemptInventoryRow | SdkInventoryRow;

const inventoryRows = [
  [0, "node.status", "status"],
  [0, "monitor.bootstrap.create", "createMonitorBootstrap"],
  [1, "presentation.catalog.show", "showPresentationCatalog"],
  [1, "presentation.workspace-directory.show", "showWorkspaceDirectory"],
  [1, "presentation.project-list.show", "showProjectList"],
  [1, "presentation.session-list.show", "showSessionList"],
  [1, "container.list", "listContainers"],
  [1, "container.show", "showContainer"],
  [1, "container.index.list", "listContainerIndex"],
  [1, "container.create.preview", "previewContainerCreate"],
  [1, "container.create.confirm", "confirmContainerCreate"],
  [1, "container.rename.preview", "previewContainerRename"],
  [1, "container.rename.confirm", "confirmContainerRename"],
  [1, "hold.list", "listHolds"],
  [1, "hold.place.preview", "previewHoldPlace"],
  [1, "hold.place.confirm", "confirmHoldPlace"],
  [1, "hold.release.preview", "previewHoldRelease"],
  [1, "hold.release.confirm", "confirmHoldRelease"],
  [1, "agents.detect", "detectAgents"],
  [1, "agents.list", "listAgents"],
  [1, "agents.show", "showAgent"],
  [1, "agents.change.preview", "previewAgentChange"],
  [1, "agents.change.confirm", "confirmAgentChange"],
  [1, "connection.github.create", "createGithubConnection"],
  [1, "connection.github.show", "showGithubConnections"],
  [1, "connection.github.revoke", "revokeGithubConnection"],
  [1, "pr.link", "linkPullRequest"],
  [1, "pr.status", "showPullRequestStatus"],
  [1, "pr.watch", "watchPullRequest"],
  [1, "goal.set", "setGoal"],
  [1, "goal.show", "showGoal"],
  [1, "goal.update", "updateGoal"],
  [1, "goal.clear", "clearGoal"],
  [1, "goal.mark", "markGoal"],
  [1, "goal.transition", "transitionGoal"],
  [1, "webhooks.list", "listWebhooks"],
  [1, "webhooks.deliveries", "listWebhookDeliveries"],
  [1, "webhooks.change.preview", "previewWebhookChange"],
  [1, "webhooks.change.confirm", "confirmWebhookChange"],
  [1, "node.pairing.show", "showPairings"],
  [1, "node.pairing.preview", "previewPairing"],
  [1, "node.pairing.confirm", "confirmPairing"],
  [1, "node.pairing.redeem", "redeemPairing"],
  [1, "node.principal.show", "showPrincipals"],
  [1, "node.principal.preview", "previewPrincipal"],
  [1, "node.principal.confirm", "confirmPrincipal"],
  [1, "node.reach.show", "showReach"],
  [1, "node.reach.preview", "previewReach"],
  [1, "node.reach.confirm", "confirmReach"],
  [1, "node.update.show", "showNodeUpdate"],
  [1, "node.update.check", "checkNodeUpdate"],
  [1, "node.update.policy.get", "getNodeUpdatePolicy"],
  [1, "node.update.policy.set", "setNodeUpdatePolicy"],
  [1, "node.update.pause", "pauseNodeUpdate"],
  [1, "node.update.resume", "resumeNodeUpdate"],
  [1, "node.update.rollback.preview", "previewNodeUpdateRollback"],
  [1, "node.update.rollback.confirm", "confirmNodeUpdateRollback"],
  [1, "node.update.apply.preview", "previewNodeUpdateApply"],
  [1, "node.update.apply.confirm", "confirmNodeUpdateApply"],
  [1, "skills.sync.show", "showSkillsSync"],
  [1, "skills.sync.preview", "previewSkillsSync"],
  [1, "skills.sync.confirm", "confirmSkillsSync"],
  [1, "routine.list", "listRoutines"],
  [1, "routine.show", "showRoutine"],
  [1, "routine.runs", "listRoutineRuns"],
  [1, "routine.create.preview", "previewRoutineCreate"],
  [1, "routine.create.confirm", "confirmRoutineCreate"],
  [1, "routine.pause", "pauseRoutine"],
  [1, "routine.resume", "resumeRoutine"],
  [1, "routine.disable.preview", "previewRoutineDisable"],
  [1, "routine.disable.confirm", "confirmRoutineDisable"],
  [1, "routine.run.preview", "previewRoutineRun"],
  [1, "routine.run.confirm", "confirmRoutineRun"],
  [1, "routine.trigger.list", "listRoutineTriggers"],
  [1, "routine.trigger.create.preview", "previewRoutineTriggerCreate"],
  [1, "routine.trigger.create.confirm", "confirmRoutineTriggerCreate"],
  [1, "routine.trigger.disable", "disableRoutineTrigger"],
  [1, "interaction.create", "createInteraction"],
  [1, "interaction.list", "listInteractions"],
  [1, "interaction.show", "showInteraction"],
  [1, "interaction.respond", "respondToInteraction"],
  [1, "interaction.cancel", "cancelInteraction"],
  [1, "connection.create", "createConnection"],
  [1, "connection.list", "listConnections"],
  [1, "connection.show", "showConnection"],
  [1, "connection.state.set", "setConnectionState"],
  [1, "connection.capacity.set", "setConnectionCapacity"],
  [1, "connection.usage.show", "showConnectionUsage"],
  [1, "connection.gateway.create", "createGatewayConnection"],
  [1, "connection.models.list", "listConnectionModels"],
  [1, "connection.grant.list", "listConnectionGrants"],
  [1, "connection.grant.set.preview", "previewConnectionGrant"],
  [1, "connection.grant.set.confirm", "confirmConnectionGrant"],
  [1, "connection.pool.list", "listConnectionPools"],
  [1, "connection.pool.set.preview", "previewConnectionPool"],
  [1, "connection.pool.set.confirm", "confirmConnectionPool"],
  [1, "connection.login.start", "startConnectionLogin"],
  [1, "connection.detect", "detectConnections"],
  [1, "connection.system.preview", "previewSystemConnections"],
  [1, "connection.system.confirm", "confirmSystemConnections"],
  [1, "connection.upkeep.refresh", "refreshConnectionUpkeep"],
  [1, "connection.upkeep.preview", "previewConnectionUpkeep"],
  [1, "connection.upkeep.confirm", "confirmConnectionUpkeep"],
  [1, "approval.list", "listApprovals"],
  [1, "approval.show", "showApproval"],
  [1, "approval.respond", "respondToApproval"],
  [1, "inbox.list", "listInbox"],
  [1, "inbox.show", "showInboxItem"],
  [1, "inbox.respond", "respondToInboxItem"],
  [1, "inbox.settle", "settleInboxItem"],
  [1, "inbox.snooze", "snoozeInboxItem"],
  [
    3,
    "secret.request",
    "requestSecret",
    "SDK-only and release-disabled: a Session asks for a secret with its own credential, and a person sets it with secret set",
  ],
  [1, "secret.set.preview", "previewSecretSet"],
  [1, "secret.set.confirm", "confirmSecretSet"],
  [1, "port.lease.acquire", "acquirePortLease"],
  [1, "port.lease.renew", "renewPortLease"],
  [1, "port.lease.release", "releasePortLease"],
  [1, "port.lease.list", "listPortLeases"],
  [1, "integration.plan.codex", "planCodexIntegration"],
  [1, "integration.status.codex", "statusCodexIntegration"],
  [1, "integration.apply.codex", "applyCodexIntegration"],
  [1, "integration.remove.codex", "removeCodexIntegration"],
  [1, "integration.plan.claude-code", "planClaudeCodeIntegration"],
  [1, "integration.status.claude-code", "statusClaudeCodeIntegration"],
  [1, "integration.apply.claude-code", "applyClaudeCodeIntegration"],
  [1, "integration.remove.claude-code", "removeClaudeCodeIntegration"],
  [1, "context.show", "showCurrentContext"],
  [1, "execution.catalog.get", "readExecutionCatalog"],
  [1, "execution.command.run", "runExecutionCommand"],
  [1, "execution.file.read", "readExecutionFile"],
  [1, "execution.checkpoint.create", "createExecutionCheckpoint"],
  [1, "execution.checkpoint.show", "showExecutionCheckpoint"],
  [1, "execution.worktree.create", "createExecutionWorktree"],
  [1, "execution.worktree.import", "importExecutionWorktree"],
  [1, "execution.worktree.status", "showExecutionWorktreeStatus"],
  [1, "execution.worktree.reconcile", "reconcileExecutionWorktree"],
  [1, "execution.worktree.remove.plan", "planExecutionWorktreeRemove"],
  [1, "execution.worktree.remove.apply", "removeExecutionWorktree"],
  [1, "execution.placement.create", "createExecutionPlacement"],
  [1, "execution.placement.show", "showExecutionPlacement"],
  [1, "node.remote.install.preview", "previewRemoteNodeInstall"],
  [1, "node.remote.install.confirm", "confirmRemoteNodeInstall"],
  [1, "node.remote.list", "listRemoteNodes"],
  [1, "node.remote.register.preview", "previewRemoteNodeRegister"],
  [1, "node.remote.register.confirm", "confirmRemoteNodeRegister"],
  [1, "node.remote.remove.preview", "previewRemoteNodeRemove"],
  [1, "node.remote.remove.confirm", "confirmRemoteNodeRemove"],
  [
    2,
    "node.shutdown",
    "shutdown",
    "Lifecycle: the operator or Desktop stops the Node, the CLI never owns the Node lifecycle",
  ],
  [0, "project.register", "registerProject"],
  [1, "project.create.preview", "previewProjectCreate"],
  [1, "project.create.confirm", "confirmProjectCreate"],
  [1, "project.rename.preview", "previewProjectRename"],
  [1, "project.rename.confirm", "confirmProjectRename"],
  [1, "project.guard.show", "showProjectGuard"],
  [1, "project.guard.preview", "previewProjectGuard"],
  [1, "project.guard.confirm", "confirmProjectGuard"],
  [1, "project.instructions.show", "showProjectInstructions"],
  [
    1,
    "project.instructions.change.preview",
    "previewProjectInstructionsChange",
  ],
  [
    1,
    "project.instructions.change.confirm",
    "confirmProjectInstructionsChange",
  ],
  [1, "project.knowledge.list", "listProjectKnowledge"],
  [
    3,
    "project.knowledge.search",
    "searchProjectKnowledge",
    "SDK-only and release-disabled: a Session of the Project searches its knowledge through the worker tool, and the operator has no search command",
  ],
  [1, "project.knowledge.add.preview", "previewProjectKnowledgeAdd"],
  [1, "project.knowledge.add.confirm", "confirmProjectKnowledgeAdd"],
  [1, "project.knowledge.add.chunk", "sendProjectKnowledgeChunk"],
  [1, "project.knowledge.add.commit", "commitProjectKnowledgeAdd"],
  [1, "project.knowledge.remove.preview", "previewProjectKnowledgeRemove"],
  [1, "project.knowledge.remove.confirm", "confirmProjectKnowledgeRemove"],
  [0, "project.list", "listProjects"],
  [0, "project.show", "showProject"],
  [0, "project.context.record", "recordProjectContext"],
  [0, "project.context.list", "listProjectContext"],
  [0, "project.context.show", "showProjectContext"],
  [1, "provider.pool.list", "listProviderPools"],
  [0, "receipt.list", "listReceipts"],
  [0, "receipt.get", "getReceipt"],
  [1, "run.create", "createOrchestrationRun"],
  [1, "run.list", "listOrchestrationRuns"],
  [1, "run.show", "showOrchestrationRun"],
  [1, "run.task.list", "listOrchestrationTasks"],
  [1, "run.task.show", "showOrchestrationTask"],
  [1, "run.inbox.check", "checkOrchestrationInbox"],
  [1, "run.inbox.ack", "acknowledgeOrchestrationDelivery"],
  [1, "run.question.open", "openOrchestrationQuestion"],
  [1, "run.question.reply", "replyOrchestrationQuestion"],
  [1, "run.question.cancel", "cancelOrchestrationQuestion"],
  [1, "run.dispatch.show", "showOrchestrationDispatch"],
  [1, "run.dispatch.settle-terminal", "settleOrchestrationDispatchTerminal"],
  [1, "run.ledger.create", "createRunLedger"],
  [1, "run.ledger.list", "listRunLedgers"],
  [1, "run.ledger.task.list", "listRunLedgerTasks"],
  [1, "run.ledger.task.show", "showRunLedgerTask"],
  [1, "run.ledger.task.dispatch", "dispatchRunLedgerTask"],
  [1, "run.ledger.task.settle", "settleRunLedgerTask"],
  [1, "board.task.create", "createBoardTask"],
  [1, "board.task.plan", "planBoardTasks"],
  [1, "board.task.claim", "claimBoardTask"],
  [1, "board.task.renew", "renewBoardTask"],
  [1, "board.task.release", "releaseBoardTask"],
  [1, "board.task.complete", "completeBoardTask"],
  [1, "board.task.fail", "failBoardTask"],
  [1, "board.task.cancel", "cancelBoardTask"],
  [1, "board.task.reopen", "reopenBoardTask"],
  [1, "board.task.assign", "assignBoardTask"],
  [1, "board.task.promote", "promoteBoardThread"],
  [1, "board.task.needs.replace", "replaceBoardTaskNeeds"],
  [1, "board.task.list", "listBoardTasks"],
  [1, "board.task.show", "showBoardTask"],
  [1, "board.message.post", "postBoardMessage"],
  [1, "board.message.reply", "replyToBoardMessage"],
  [1, "board.path.read", "readBoardPath"],
  [1, "board.thread.show", "showBoardThread"],
  [
    3,
    "integration.plan.pi-rpc",
    "planPiRpcIntegration",
    "SDK-only and release-disabled: Pi RPC integration planning has no command",
  ],
  [
    3,
    "integration.apply.pi-rpc",
    "applyPiRpcIntegration",
    "SDK-only and release-disabled: applying a Pi RPC integration has no command",
  ],
  [
    3,
    "integration.status.pi-rpc",
    "statusPiRpcIntegration",
    "SDK-only and release-disabled: Pi RPC integration status has no command",
  ],
  [
    3,
    "integration.remove.pi-rpc",
    "removePiRpcIntegration",
    "SDK-only and release-disabled: removing a Pi RPC integration has no command",
  ],
  [
    3,
    "harness.installed.list",
    "listInstalledHarnesses",
    "SDK-only and release-disabled: agents detect is the command that lists installed harnesses",
  ],
  [
    3,
    "runtime.probe",
    "probeRuntime",
    "SDK-only and release-disabled: probing one harness runtime has no command",
  ],
  [1, "session.archive", "archiveSession"],
  [0, "session.create", "createSession"],
  [1, "session.diff", "diffSession"],
  [0, "session.events.list", "listSessionEvents"],
  [1, "session.inbox.ack", "acknowledgeSessionDelivery"],
  [1, "session.agent-permission.preview", "previewAgentPermission"],
  [1, "session.agent-permission.confirm", "confirmAgentPermission"],
  [1, "session.inbox.check", "checkSessionInbox"],
  [1, "session.wait", "waitSession"],
  [0, "session.list", "listSessions"],
  [1, "session.message.send", "sendSessionMessage"],
  [0, "session.observe", "observeSessions"],
  [1, "session.resume", "resumeSession"],
  [0, "session.show", "showSession"],
  [1, "session.start", "startSession"],
  [1, "session.stop", "stopSession"],
  [1, "execution.relocation.plan", "planExecutionRelocation"],
  [1, "execution.relocation.apply", "applyExecutionRelocation"],
  [1, "execution.relocation.show", "showExecutionRelocation"],
  [1, "execution.relocation.reconcile", "reconcileExecutionRelocation"],
  [1, "terminal.create", "createTerminal"],
  [1, "terminal.controller.request", "requestTerminalController"],
  [1, "terminal.controller.request.show", "showTerminalControllerRequest"],
  [1, "terminal.controller.acquire", "acquireTerminalController"],
  [1, "terminal.controller.release", "releaseTerminalController"],
  [
    4,
    "terminal.controller.renew",
    "Unavailable: the Node rejects live Terminal controller renewal until it is release-enabled",
  ],
  [1, "terminal.events.list", "listTerminalEvents"],
  [1, "terminal.input.write", "writeTerminalInput"],
  [1, "terminal.list", "listTerminals"],
  [
    4,
    "terminal.mutation.reconcile",
    "Unavailable: the Node rejects live Terminal mutation reconciliation until it is release-enabled",
  ],
  [
    4,
    "terminal.observer.attach",
    "Unavailable: the Node rejects live Terminal observer attach until it is release-enabled",
  ],
  [
    4,
    "terminal.observer.check",
    "Unavailable: the Node rejects live Terminal observer checks until they are release-enabled",
  ],
  [
    4,
    "terminal.observer.detach",
    "Unavailable: the Node rejects live Terminal observer detach until it is release-enabled",
  ],
  [
    4,
    "terminal.observer.resync",
    "Unavailable: the Node rejects live Terminal observer resync until it is release-enabled",
  ],
  [1, "terminal.read", "readTerminal"],
  [1, "terminal.session.resize", "resizeTerminal"],
  [1, "terminal.show", "showTerminal"],
  [1, "terminal.session.signal", "signalTerminal"],
  [1, "terminal.session.close", "closeTerminal"],
  [
    4,
    "terminal.session.delete",
    "Unavailable: the Node rejects live Terminal session deletion until it is release-enabled",
  ],
  [
    4,
    "terminal.session.restart",
    "Unavailable: the Node rejects live Terminal session restart until it is release-enabled",
  ],
  [1, "turn.attachment.policy", "showTurnAttachmentPolicy"],
  [1, "turn.cancel", "cancelTurn"],
  [1, "turn.interrupt", "interruptTurn"],
  [1, "turn.queue.list", "listTurnQueue"],
  [1, "turn.send", "sendTurn"],
  [1, "turn.show", "showTurn"],
  [1, "turn.wait", "waitTurns"],
  [
    3,
    "voice.orchestrator.context.show",
    "showVoiceOrchestratorContext",
    "Desktop voice only: the Desktop voice client reads the orchestrator context (projections.cli is false)",
  ],
  [
    3,
    "voice.orchestrator.tool.call",
    "callVoiceOrchestratorTool",
    "Voice only: the voice tool and Desktop call it (projections.cli is false)",
  ],
  [
    3,
    "voice.managed-turn.preview",
    "previewVoiceManagedTurn",
    "Desktop voice only: the Desktop voice client previews a managed turn (projections.cli is false)",
  ],
  [
    3,
    "voice.managed-turn.confirm",
    "confirmVoiceManagedTurn",
    "Desktop voice only: the Desktop voice client confirms a managed turn (projections.cli is false)",
  ],
  [
    3,
    "voice.pi.relay",
    "relayVoiceToPi",
    "Desktop voice only: relays a voice turn to the Pi agent (projections.cli is false)",
  ],
  [
    3,
    "voice.pi.relay.preview",
    "previewVoiceToPi",
    "Desktop voice only: previews a voice relay to the Pi agent (projections.cli is false)",
  ],
  [
    3,
    "voice.pi.relay.reconcile",
    "reconcileVoiceToPi",
    "Desktop voice only: reconciles a voice relay to the Pi agent (projections.cli is false)",
  ],
  [1, "workspace.context.show", "showWorkspaceContext"],
  [0, "workspace.list", "listWorkspaces"],
  [1, "workspace.membership.attach", "attachWorkspaceMembership"],
  [1, "workspace.select", "selectWorkspace"],
  [1, "workspace.execution.show", "showWorkspaceExecution"],
  [1, "workspace.execution.configure", "configureWorkspaceExecution"],
  [0, "workspace.show", "showWorkspace"],
  [0, "workspace.repository.attach", "attachWorkspaceRepository"],
  [1, "discovery.sessions.list", "listDiscoveredSessions"],
  [1, "session.adopt.preview", "previewSessionAdopt"],
  [1, "session.adopt.confirm", "confirmSessionAdopt"],
  [1, "session.history.read", "readSessionHistory"],
  [1, "reference.resolve", "call"],
  [1, "session.fork.preview", "call"],
  [1, "session.fork.confirm", "call"],
  [1, "session.setup.preview", "call"],
  [1, "session.setup.confirm", "call"],
  [1, "session.switch.preview", "call"],
  [1, "session.switch.confirm", "call"],
  [1, "session.command.list", "call"],
  [
    3,
    "session.command.send",
    "call",
    "SDK-only and release-disabled: the coordinator tool passes it through; session command send previews and confirms",
  ],
  [1, "session.command.preview", "call"],
  [1, "session.command.confirm", "call"],
  [1, "session.spawn.preview", "call"],
  [1, "session.spawn.confirm", "call"],
  [1, "session.spawn.record", "call"],
  [1, "session.spawn-caps.show", "call"],
  [1, "session.spawn-caps.preview", "call"],
  [1, "session.spawn-caps.confirm", "call"],
  [1, "session.pause.preview", "call"],
  [1, "session.pause.confirm", "call"],
  [1, "session.placement.show", "call"],
  [1, "session.rename", "call"],
  [1, "session.git.status", "call"],
  [1, "workspace.branches.list", "call"],
  [1, "workspace.code-host.show", "call"],
  [1, "turn.steer.preview", "call"],
  [1, "turn.steer.confirm", "call"],
  [1, "connection.executors.list", "call"],
  [1, "connection.executors.show", "call"],
  [1, "events.read", "call"],
  [1, "team-workspace.bootstrap.preview", "previewTeamWorkspaceBootstrap"],
  [1, "team-workspace.bootstrap.apply", "applyTeamWorkspaceBootstrap"],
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

export const CLI_NODE_OPERATION_INVENTORY: readonly CliNodeOperationInventoryEntry[] =
  protocolInventoryIsExhaustive && sdkInventoryIsExhaustive
    ? inventoryRows.map((row): CliNodeOperationInventoryEntry =>
        row[0] === 4
          ? { classification: classifications[row[0]], method: row[1] }
          : {
              classification: classifications[row[0]],
              method: row[1],
              sdkOperation: row[2],
            },
      )
    : [];

type StreamInventoryRow = readonly [
  operationId:
    NodeApiObservationFrame["operationId"] | SessionAttachFrame["operationId"],
  sdkStream: keyof typeof SdkNodeEffect,
];

/**
 * Node stream operations the CLI attaches to, and the SDK Effect stream each
 * reads; the command tree holds their commands.
 */
const streamInventoryRows = [
  ["session.attach", "attachSessionEffect"],
] as const satisfies readonly StreamInventoryRow[];

export const CLI_NODE_STREAM_INVENTORY: readonly {
  readonly classification: "callable_source_candidate_release_disabled";
  readonly operationId: StreamInventoryRow[0];
  readonly sdkStream: StreamInventoryRow[1];
}[] = streamInventoryRows.map(([operationId, sdkStream]) => ({
  classification: "callable_source_candidate_release_disabled" as const,
  operationId,
  sdkStream,
}));
